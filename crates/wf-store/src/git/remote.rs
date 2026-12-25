//! Sync a folder repo with one https remote: status, pull, push. Ported from the remote half of apps/shell/sidecar/src/vault-git.ts.

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use git2::build::CheckoutBuilder;
use git2::{
    AutotagOption, CheckoutNotificationType, Cred, Delta, ErrorCode, FetchOptions, Index,
    IndexConflict, IndexEntry, Object, Oid, PushOptions, RemoteCallbacks, RemoteRedirect,
    Repository, Signature,
};

use crate::git::repo::{Author, FolderRepo, RepoError, write_excludes};
use crate::now_ms;
use wf_core::ink::ink_paths::{ink_chunk_path, ink_strokes_dir, parse_ink_chunk_path};
use wf_core::sync::folder_layout::{conflict_copy_path, day_stamp};
use wf_core::workspace::safe_workspace_path;

/// Name of the remote WeaveForge adds; the user's own remotes (e.g. origin) are never touched.
pub const SYNC_REMOTE: &str = "weaveforge";
/// The only branch synced.
pub const SYNC_BRANCH: &str = "main";
/// Author of commits made by sync (pending changes, merges).
pub const SYNC_AUTHOR: Author<'static> = Author {
    name: "WeaveForge",
    email: "sync@weaveforge.local",
};
/// Why a push was refused when the remote has commits this folder lacks.
pub const PULL_FIRST: &str = "The remote has changes this folder does not. Pull first.";
/// Most commits counted when comparing with the remote; a larger count reads as the cap.
pub const WALK_CAP: usize = 100_000;

/// Where to sync and how to sign in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteConfig {
    /// The https URL, without the token.
    pub url: String,
    /// Sent as the password; never stored in the repo.
    pub token: Option<String>,
    /// Defaults to `x-access-token`; Overleaf uses `git`.
    pub username: Option<String>,
}

/// How this folder compares with the remote.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteStatus {
    /// The remote URL, or `None` when the folder is not a repository.
    pub url: Option<String>,
    /// The branch synced.
    pub branch: String,
    /// Commits this folder has that the remote lacks.
    pub ahead: usize,
    /// Commits the remote has that this folder lacks.
    pub behind: usize,
}

/// What a pull did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PullOutcome {
    /// Nothing to bring in.
    UpToDate,
    /// The folder moved forward to the remote's tip.
    FastForward {
        /// The new tip.
        oid: String,
    },
    /// The remote's changes were merged with the folder's.
    Merged {
        /// The merge commit.
        oid: String,
    },
    /// Files changed on both sides; nothing was written.
    Conflict {
        /// The conflicting paths, sorted.
        files: Vec<String>,
    },
}

/// What a push did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PushOutcome {
    /// Commits were sent.
    Pushed,
    /// The remote already has every commit.
    UpToDate,
    /// The remote refused the push.
    Rejected {
        /// Why, in plain words.
        reason: String,
    },
}

/// How this folder compares with its remote; never writes to the remote.
///
/// # Errors
/// When the folder or the remote cannot be read.
pub fn remote_status(repo: &FolderRepo, config: &RemoteConfig) -> Result<RemoteStatus, RepoError> {
    if !repo.is_repo() {
        return Ok(RemoteStatus {
            url: None,
            branch: repo.branch().to_owned(),
            ahead: 0,
            behind: 0,
        });
    }
    status_inner(repo, config).map_err(|e| redact_error(e, config))
}

fn status_inner(repo: &FolderRepo, config: &RemoteConfig) -> Result<RemoteStatus, RepoError> {
    let r = prepare(repo, config)?;
    let theirs = fetch(&r, config, repo.branch())?;
    let head = head_oid(&r)?;
    let (ahead, behind) = match (head, theirs) {
        (Some(h), None) => (count_reachable(&r, h)?, 0),
        (None, Some(t)) => (0, count_reachable(&r, t)?),
        (Some(h), Some(t)) => r.graph_ahead_behind(h, t)?,
        (None, None) => (0, 0),
    };
    Ok(RemoteStatus {
        url: Some(config.url.clone()),
        branch: repo.branch().to_owned(),
        ahead,
        behind,
    })
}

/// Brings the remote's changes into the folder, merging when both sides changed.
///
/// # Errors
/// When git cannot read or write the folder, or the remote cannot be reached.
pub fn pull(repo: &FolderRepo, config: &RemoteConfig) -> Result<PullOutcome, RepoError> {
    pull_inner(repo, config, None, &Cell::new(None)).map_err(|e| redact_error(e, config))
}

/// What a pull did, with the workspace paths it wrote.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullBatch {
    /// What the pull did.
    pub outcome: PullOutcome,
    /// Paths the pull added, changed or removed, sorted; empty when nothing came in.
    pub paths: Vec<String>,
}

/// Like [`pull`], and lists the paths the pull wrote. This folder's
/// own pending changes are committed first and are not listed.
///
/// # Errors
/// As [`pull`].
pub fn pull_listing(repo: &FolderRepo, config: &RemoteConfig) -> Result<PullBatch, RepoError> {
    let before = Cell::new(None);
    let outcome = pull_inner(repo, config, None, &before).map_err(|e| redact_error(e, config))?;
    let paths = match outcome {
        PullOutcome::FastForward { .. } | PullOutcome::Merged { .. } => {
            let r = repo.open()?;
            match head_oid(&r)? {
                Some(after) => changed_paths(&r, before.get(), after)?,
                None => Vec::new(),
            }
        }
        PullOutcome::UpToDate | PullOutcome::Conflict { .. } => Vec::new(),
    };
    Ok(PullBatch { outcome, paths })
}

/// Paths that differ between commit `old` (`None` = the empty tree) and commit `new`, sorted.
///
/// # Errors
/// When git cannot read either commit.
pub fn changed_paths(r: &Repository, old: Option<Oid>, new: Oid) -> Result<Vec<String>, RepoError> {
    let old_tree = old
        .map(|oid| r.find_commit(oid).and_then(|commit| commit.tree()))
        .transpose()?;
    let new_tree = r.find_commit(new)?.tree()?;
    let diff = r.diff_tree_to_tree(old_tree.as_ref(), Some(&new_tree), None)?;
    let mut paths = BTreeSet::new();
    for delta in diff.deltas() {
        for file in [delta.old_file(), delta.new_file()] {
            // A non-UTF-8 name (possible on Unix) is listed lossily rather than dropped, so the
            // change still reaches the batch.
            if let Some(path) = file.path().map(|p| p.to_string_lossy()) {
                let _ = paths.insert(path.replace('\\', "/"));
            }
        }
    }
    Ok(paths.into_iter().collect())
}

/// How to settle files changed on both sides.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PullChoice {
    /// Keep this folder's copy.
    KeepMine,
    /// Take the remote's copy.
    TakeRemote,
    /// Keep this folder's copy and put the remote's beside it as `name (conflict <day>).ext`.
    KeepBoth,
}

/// Like [`pull`], but settles files changed on both sides by `choice`.
///
/// A file on disk that is not in history (ignored or over the size cap) is still never
/// overwritten: that case stays a conflict.
///
/// # Errors
/// When git cannot read or write the folder, or the remote cannot be reached.
pub fn pull_resolving(
    repo: &FolderRepo,
    config: &RemoteConfig,
    choice: PullChoice,
) -> Result<PullOutcome, RepoError> {
    pull_inner(repo, config, Some(choice), &Cell::new(None)).map_err(|e| redact_error(e, config))
}

fn pull_inner(
    repo: &FolderRepo,
    config: &RemoteConfig,
    choice: Option<PullChoice>,
    before: &Cell<Option<Oid>>,
) -> Result<PullOutcome, RepoError> {
    let r = prepare(repo, config)?;
    commit_pending(repo)?;
    let Some(theirs) = fetch(&r, config, repo.branch())? else {
        return Ok(PullOutcome::UpToDate);
    };
    let head = head_oid(&r)?;
    before.set(head);
    if let Some(h) = head
        && (h == theirs || r.graph_descendant_of(h, theirs)?)
    {
        return Ok(PullOutcome::UpToDate);
    }
    let head_tree = head
        .map(|h| r.find_commit(h).and_then(|c| c.tree()))
        .transpose()?;
    let theirs_tree = r.find_commit(theirs)?.tree()?;
    let diff = r.diff_tree_to_tree(head_tree.as_ref(), Some(&theirs_tree), None)?;
    let mut collisions = BTreeSet::new();
    for delta in diff.deltas() {
        if matches!(delta.status(), Delta::Added | Delta::Typechange)
            && let Some(path) = delta.new_file().path()
        {
            let Some(path_str) = path.to_str() else {
                return Err(RepoError::Git(format!(
                    "Refusing non-UTF-8 remote path: {}",
                    path.display()
                )));
            };
            if !is_safe_conflict_path(path_str) {
                return Err(RepoError::Git(format!(
                    "Refusing unsafe remote path: {path_str}"
                )));
            }
            if fs::symlink_metadata(repo.root().join(path)).is_ok() {
                let _ = collisions.insert(path_str.to_owned());
            }
        }
    }
    if !collisions.is_empty() {
        return Ok(PullOutcome::Conflict {
            files: collisions.into_iter().collect(),
        });
    }
    match head {
        Some(ours) if !r.graph_descendant_of(theirs, ours)? => {
            merge_into_head(&r, ours, theirs, repo.branch(), choice)
        }
        _ => fast_forward(&r, theirs),
    }
}

/// Local branch HEAD points to; the remote side is the folder's sync branch.
fn head_branch(r: &Repository) -> Result<String, RepoError> {
    r.find_reference("HEAD")?
        .symbolic_target()?
        .map(str::to_owned)
        .ok_or_else(|| RepoError::Git("HEAD is not on a branch.".to_owned()))
}

/// Checks out before moving the branch, so the files are written against the old HEAD.
fn fast_forward(r: &Repository, theirs: Oid) -> Result<PullOutcome, RepoError> {
    let branch = head_branch(r)?;
    let target = r.find_commit(theirs)?;
    if let Some(files) = checkout_safely(r, target.as_object())? {
        return Ok(PullOutcome::Conflict { files });
    }
    let _branch = r.reference(&branch, theirs, true, "sync: fast-forward")?;
    Ok(PullOutcome::FastForward {
        oid: theirs.to_string(),
    })
}

fn merge_into_head(
    r: &Repository,
    ours: Oid,
    theirs: Oid,
    branch: &str,
    choice: Option<PullChoice>,
) -> Result<PullOutcome, RepoError> {
    let our_commit = r.find_commit(ours)?;
    let their_commit = r.find_commit(theirs)?;
    let mut index = r.merge_commits(&our_commit, &their_commit, None)?;
    if index.has_conflicts() {
        match choice {
            Some(choice) => resolve_conflicts(&mut index, r.workdir(), choice)?,
            None => {
                return Ok(PullOutcome::Conflict {
                    files: conflict_paths(&index)?,
                });
            }
        }
    }
    let tree_id = index.write_tree_to(r)?;
    let tree = r.find_tree(tree_id)?;
    if let Some(files) = checkout_safely(r, tree.as_object())? {
        return Ok(PullOutcome::Conflict { files });
    }
    let sig = Signature::now(SYNC_AUTHOR.name, SYNC_AUTHOR.email)?;
    let oid = r.commit(
        Some("HEAD"),
        &sig,
        &sig,
        &format!("Merge {branch} from the remote"),
        &tree,
        &[&our_commit, &their_commit],
    )?;
    Ok(PullOutcome::Merged {
        oid: oid.to_string(),
    })
}

/// Sends the folder's commits to the remote, never forcing.
///
/// # Errors
/// When git cannot read or write the folder, or the remote cannot be reached.
pub fn push(repo: &FolderRepo, config: &RemoteConfig) -> Result<PushOutcome, RepoError> {
    push_inner(repo, config).map_err(|e| redact_error(e, config))
}

fn push_inner(repo: &FolderRepo, config: &RemoteConfig) -> Result<PushOutcome, RepoError> {
    let r = prepare(repo, config)?;
    commit_pending(repo)?;
    let Some(head) = head_oid(&r)? else {
        return Ok(PushOutcome::UpToDate);
    };
    let theirs = fetch(&r, config, repo.branch())?;
    if let Some(t) = theirs
        && (t == head || r.graph_descendant_of(t, head)?)
    {
        return Ok(PushOutcome::UpToDate);
    }
    if let Some(t) = theirs
        && !r.graph_descendant_of(head, t)?
    {
        return Ok(PushOutcome::Rejected {
            reason: PULL_FIRST.to_owned(),
        });
    }
    send(&r, config, repo.branch())
}

fn send(r: &Repository, config: &RemoteConfig, branch: &str) -> Result<PushOutcome, RepoError> {
    let refused = RefCell::new(None::<String>);
    let mut callbacks = callbacks(config);
    let _ = callbacks.push_update_reference(|_name, status| {
        if let Some(message) = status {
            *refused.borrow_mut() = Some(rejection_reason(message));
        }
        Ok(())
    });
    let mut options = PushOptions::new();
    let _ = options.remote_callbacks(callbacks);
    let _ = options.follow_redirects(RemoteRedirect::None);
    let mut remote = r.find_remote(SYNC_REMOTE)?;
    let refspec = format!("{}:refs/heads/{branch}", head_branch(r)?);
    let pushed = remote.push(&[refspec.as_str()], Some(&mut options));
    let refusal = refused.borrow().clone();
    if let Some(reason) = refusal {
        return Ok(PushOutcome::Rejected {
            reason: redact_secret_for(&reason, config.token.as_deref(), config.username.as_deref()),
        });
    }
    match pushed {
        Ok(()) => Ok(PushOutcome::Pushed),
        Err(error) => {
            let text = error.message().to_lowercase();
            if text.contains("non-fast-forward") || text.contains("fetch first") {
                Ok(PushOutcome::Rejected {
                    reason: PULL_FIRST.to_owned(),
                })
            } else {
                Err(error.into())
            }
        }
    }
}

/// One line for the Settings panel.
#[must_use]
pub fn describe_pull(outcome: &PullOutcome) -> String {
    match outcome {
        PullOutcome::UpToDate => "Already up to date.".to_owned(),
        PullOutcome::FastForward { .. } => "Pulled the remote's changes.".to_owned(),
        PullOutcome::Merged { .. } => "Merged the remote's changes with yours.".to_owned(),
        PullOutcome::Conflict { files } => {
            let n = files.len();
            let plural = if n == 1 { "" } else { "s" };
            let shown: Vec<&str> = files.iter().take(5).map(String::as_str).collect();
            let more = if n > 5 { ", …" } else { "" };
            format!(
                "Not pulled: {n} file{plural} changed on both sides ({}{more}). Your files were left as they were.",
                shown.join(", ")
            )
        }
    }
}

/// One line for the Settings panel.
#[must_use]
pub fn describe_push(outcome: &PushOutcome) -> String {
    match outcome {
        PushOutcome::Pushed => "Pushed.".to_owned(),
        PushOutcome::UpToDate => "Nothing to push.".to_owned(),
        PushOutcome::Rejected { reason } => format!("Not pushed: {reason}"),
    }
}

/// Removes a token from text before it is shown or logged (git echoes URLs and headers in errors).
#[must_use]
pub fn redact_secret(text: &str, secret: Option<&str>) -> String {
    redact_secret_for(text, secret, None)
}

/// Like `redact_secret`, also covering the base64 form with the configured username.
#[must_use]
pub fn redact_secret_for(text: &str, secret: Option<&str>, username: Option<&str>) -> String {
    let Some(secret) = secret.filter(|s| !s.is_empty()) else {
        return text.to_owned();
    };
    let mut users: Vec<&str> = username.filter(|u| !u.is_empty()).into_iter().collect();
    users.extend(["x-access-token", "git"]);
    let mut out = text.to_owned();
    for user in users {
        let encoded = base64(format!("{user}:{secret}").as_bytes());
        out = out.replace(&encoded, "***");
    }
    out.replace(secret, "***")
}

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with `=` padding; hand-rolled so no crate is needed for one redaction.
fn base64(bytes: &[u8]) -> String {
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let byte = |i: usize| u32::from(chunk.get(i).copied().unwrap_or(0));
        let n = (byte(0) << 16) | (byte(1) << 8) | byte(2);
        let kept = chunk.len() + 1;
        for index in 0..4 {
            if index < kept {
                let sextet = usize::try_from((n >> (18 - 6 * index)) & 63).unwrap_or(0);
                let symbol = BASE64_ALPHABET.get(sextet).copied().unwrap_or(b'=');
                out.push(char::from(symbol));
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn redact_error(error: RepoError, config: &RemoteConfig) -> RepoError {
    match error {
        RepoError::Git(message) => RepoError::Git(redact_secret_for(
            &message,
            config.token.as_deref(),
            config.username.as_deref(),
        )),
        other => other,
    }
}

/// True only when `asked_url` is on the configured https host and port; the token may only go there.
#[must_use]
pub fn token_may_go_to(config_url: &str, asked_url: &str) -> bool {
    wf_core::sync::git_remote::token_may_go_to(config_url, asked_url)
}

/// The one-line reason for a refused push; hook and protection messages are shown as given.
#[must_use]
pub fn rejection_reason(message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("non-fast-forward") || lower.contains("fetch first") {
        return PULL_FIRST.to_owned();
    }
    format!("The remote refused the push: {}", message.trim())
}

/// Makes sure the folder is a repository with the sync remote pointing at `config.url`.
fn prepare(repo: &FolderRepo, config: &RemoteConfig) -> Result<Repository, RepoError> {
    if !repo.is_repo() {
        repo.init()?;
    }
    let r = repo.open()?;
    if let Err(error) = r.head()
        && error.code() == ErrorCode::UnbornBranch
    {
        r.set_head(&format!("refs/heads/{}", repo.branch()))?;
    }
    write_excludes(&r)?;
    match r.find_remote(SYNC_REMOTE) {
        Ok(existing) => {
            if existing.url() != Ok(config.url.as_str()) {
                r.remote_set_url(SYNC_REMOTE, &config.url)?;
            }
        }
        Err(error) if error.code() == ErrorCode::NotFound => {
            let _remote = r.remote(SYNC_REMOTE, &config.url)?;
        }
        Err(error) => return Err(error.into()),
    }
    Ok(r)
}

/// Credentials for the sync remote; a refused token fails instead of looping.
fn callbacks<'a>(config: &RemoteConfig) -> RemoteCallbacks<'a> {
    let token = config.token.clone();
    let user = config
        .username
        .clone()
        .unwrap_or_else(|| "x-access-token".to_owned());
    let config_url = config.url.clone();
    let asked = Cell::new(0_u8);
    let mut callbacks = RemoteCallbacks::new();
    let _ = callbacks.credentials(move |url, _from, _allowed| {
        let attempt = asked.get();
        asked.set(attempt.saturating_add(1));
        match &token {
            None => Err(git2::Error::from_str(
                "The remote asked for a sign-in; add a token.",
            )),
            Some(_) if !token_may_go_to(&config_url, url) => Err(git2::Error::from_str(
                "The remote asked for a sign-in from another host.",
            )),
            Some(_) if attempt > 0 => Err(git2::Error::from_str("The token was refused.")),
            Some(secret) => Cred::userpass_plaintext(&user, secret),
        }
    });
    callbacks
}

/// Fetches the remote's sync branch; `None` when the remote has no such branch yet.
fn fetch(r: &Repository, config: &RemoteConfig, branch: &str) -> Result<Option<Oid>, RepoError> {
    let mut remote = r.find_remote(SYNC_REMOTE)?;
    let mut options = FetchOptions::new();
    let _ = options.remote_callbacks(callbacks(config));
    let _ = options
        .download_tags(AutotagOption::None)
        .follow_redirects(RemoteRedirect::None);
    let refspec = format!("+refs/heads/{branch}:refs/remotes/{SYNC_REMOTE}/{branch}");
    remote.fetch(&[refspec.as_str()], Some(&mut options), None)?;
    match r.find_reference(&format!("refs/remotes/{SYNC_REMOTE}/{branch}")) {
        Ok(reference) => Ok(reference.target()),
        Err(error) if error.code() == ErrorCode::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

/// Commits the folder's permitted pending changes under the sync author.
fn commit_pending(repo: &FolderRepo) -> Result<(), RepoError> {
    let changes = repo.status()?;
    if changes.is_empty() {
        return Ok(());
    }
    let _committed = repo.commit_described(SYNC_AUTHOR)?;
    Ok(())
}

/// The commit HEAD points at, or `None` when the branch is unborn.
fn head_oid(r: &Repository) -> Result<Option<Oid>, RepoError> {
    match r.head() {
        Ok(reference) => Ok(Some(reference.peel_to_commit()?.id())),
        Err(error) if matches!(error.code(), ErrorCode::UnbornBranch | ErrorCode::NotFound) => {
            Ok(None)
        }
        Err(error) => Err(error.into()),
    }
}

fn count_reachable(r: &Repository, from: Oid) -> Result<usize, RepoError> {
    let mut walk = r.revwalk()?;
    walk.push(from)?;
    Ok(walk
        .take(WALK_CAP)
        .collect::<Result<Vec<Oid>, git2::Error>>()?
        .len())
}

/// Checks out `target` without overwriting local work; `Some(paths)` lists what blocked it.
fn checkout_safely(r: &Repository, target: &Object<'_>) -> Result<Option<Vec<String>>, RepoError> {
    let blocked = RefCell::new(Vec::<String>::new());
    let result = {
        let mut builder = CheckoutBuilder::new();
        let _ = builder
            .safe()
            .notify_on(CheckoutNotificationType::CONFLICT)
            .notify(|_kind, path, _old, _new, _work| {
                if let Some(path) = path {
                    blocked
                        .borrow_mut()
                        .push(path.to_string_lossy().replace('\\', "/"));
                }
                true
            });
        r.checkout_tree(target, Some(&mut builder))
    };
    let mut files = blocked.into_inner();
    match result {
        Ok(()) => Ok(None),
        Err(error) if error.code() == ErrorCode::Conflict || !files.is_empty() => {
            files.sort();
            files.dedup();
            Ok(Some(files))
        }
        Err(error) => Err(error.into()),
    }
}

/// Index entry bits that hold the merge stage.
const STAGE_MASK: u16 = 0x3000;

/// True when `path` is already a normalized, safe relative workspace path
/// (delegating to [`safe_workspace_path`] for cross-platform safety, rejecting
/// backslashes, NUL bytes, `.git` segments, and Windows drive-prefixed segments).
fn is_safe_conflict_path(path: &str) -> bool {
    if path.contains(['\\', '\0']) {
        return false;
    }
    if path.split('/').any(|seg| {
        seg.eq_ignore_ascii_case(".git")
            || (seg.len() >= 2
                && seg.as_bytes()[0].is_ascii_alphabetic()
                && seg.as_bytes()[1] == b':')
    }) {
        return false;
    }
    safe_workspace_path(path).as_deref() == Ok(path)
}

/// Replaces every conflict in `index` with the side(s) `choice` keeps.
fn resolve_conflicts(
    index: &mut Index,
    workdir: Option<&Path>,
    choice: PullChoice,
) -> Result<(), RepoError> {
    let conflicts = index
        .conflicts()?
        .collect::<Result<Vec<IndexConflict>, git2::Error>>()?;
    let mut copies = Vec::new();
    for conflict in conflicts {
        let Some(path) = [&conflict.our, &conflict.their, &conflict.ancestor]
            .into_iter()
            .flatten()
            .next()
            .map(|entry| String::from_utf8_lossy(&entry.path).into_owned())
        else {
            continue;
        };
        if !is_safe_conflict_path(&path) {
            return Err(RepoError::Git(format!(
                "Refusing unsafe conflict path: {path}"
            )));
        }
        index.conflict_remove(Path::new(&path))?;
        let (keep, beside) = match choice {
            PullChoice::KeepMine => (conflict.our, None),
            PullChoice::TakeRemote => (conflict.their, None),
            // With one side deleted, keeping both is keeping the one that is left.
            PullChoice::KeepBoth => match (conflict.our, conflict.their) {
                (Some(our), their) => (Some(our), their),
                (None, their) => (their, None),
            },
        };
        if let Some(entry) = keep {
            index.add(&unstaged(entry))?;
        }
        if let Some(mut entry) = beside {
            // An ink page is read by its chunk id, so their side becomes a new page of the note.
            let copy = match parse_ink_chunk_path(&path)
                .and_then(|page| free_page_name(index, workdir, &page.note_path))
            {
                Some(copy) => copy,
                None => free_name(index, workdir, &path).ok_or_else(|| {
                    RepoError::Git(format!("Refusing unsafe conflict copy path for: {path}"))
                })?,
            };
            entry.path = copy.clone().into_bytes();
            index.add(&unstaged(entry))?;
            copies.push((path, copy));
        }
    }
    // Once every conflict is settled, each copied note gets its own copy of the note's ink.
    for (path, copy) in copies {
        copy_ink_entries(index, &path, &copy)?;
    }
    Ok(())
}

/// Adds the index entries of `note`'s ink folder again under `copy`'s ink folder (same blobs),
/// since ink pairs with a note by name only. Nothing for a file that is not a note.
fn copy_ink_entries(index: &mut Index, note: &str, copy: &str) -> Result<(), RepoError> {
    let (Ok(from), Ok(to)) = (ink_strokes_dir(note), ink_strokes_dir(copy)) else {
        return Ok(());
    };
    let from = format!("{from}/");
    let entries: Vec<IndexEntry> = index
        .iter()
        .filter(|entry| entry.flags & STAGE_MASK == 0 && entry.path.starts_with(from.as_bytes()))
        .collect();
    for mut entry in entries {
        let rest = String::from_utf8_lossy(&entry.path[from.len()..]).into_owned();
        let target = format!("{to}/{rest}");
        if index.get_path(Path::new(&target), 0).is_none() {
            entry.path = target.into_bytes();
            index.add(&entry)?;
        }
    }
    Ok(())
}

fn unstaged(mut entry: IndexEntry) -> IndexEntry {
    entry.flags &= !STAGE_MASK;
    entry
}

/// `dir/name (conflict <day>).ext`, numbered when that name is taken in the index or,
/// as an untracked file, on disk (F97-P2-7). Refuses unsafe conflict paths.
fn free_name(index: &Index, workdir: Option<&Path>, path: &str) -> Option<String> {
    if !is_safe_conflict_path(path) {
        return None;
    }
    let day = day_stamp(now_ms());
    (1u32..=999_999)
        .map(|n| conflict_copy_path(path, &day, n))
        .find(|candidate| {
            is_safe_conflict_path(candidate)
                && index.get_path(Path::new(candidate), 0).is_none()
                && !workdir.is_some_and(|dir| dir.join(candidate).symlink_metadata().is_ok())
        })
}

/// A path for a new page of `note` that is free in the index and on disk: the first free
/// `page-<n>`, which the note's page order lists after its own pages. Refuses unsafe paths.
fn free_page_name(index: &Index, workdir: Option<&Path>, note: &str) -> Option<String> {
    if !is_safe_conflict_path(note) {
        return None;
    }
    (1u32..=999_999).find_map(|n| {
        let candidate = ink_chunk_path(note, &format!("page-{n}")).ok()?;
        (is_safe_conflict_path(&candidate)
            && index.get_path(Path::new(&candidate), 0).is_none()
            && !workdir.is_some_and(|dir| dir.join(&candidate).symlink_metadata().is_ok()))
        .then_some(candidate)
    })
}

/// The our-side and their-side paths of every conflict in `index`, sorted and deduplicated.
fn conflict_paths(index: &Index) -> Result<Vec<String>, RepoError> {
    let mut paths = BTreeSet::new();
    for conflict in index.conflicts()? {
        let conflict = conflict?;
        for entry in [conflict.our, conflict.their].into_iter().flatten() {
            let _ = paths.insert(String::from_utf8_lossy(&entry.path).into_owned());
        }
    }
    Ok(paths.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_conflict_path_rejects_traversal_and_absolute_paths() {
        assert!(is_safe_conflict_path("notes/hello.md"));
        assert!(is_safe_conflict_path("a.md"));
        assert!(is_safe_conflict_path(".gitignore"));
        assert!(is_safe_conflict_path(".weaveforge/config.json"));
        for bad in [
            "",
            "../escape.md",
            "notes/../../escape.md",
            "/etc/passwd",
            "C:/Windows/win.ini",
            "notes/C:/escape.md",
            "note.md:hidden",
            "notes/CON.md",
            "notes/a.",
            "notes/./a.md",
            "notes//a.md",
            ".git/config",
            ".GIT/hooks/pre-commit",
            "sub/.git/config",
            "notes\\escape.md",
            "./a.md",
            "a\0b.md",
        ] {
            assert!(!is_safe_conflict_path(bad), "should reject {bad:?}");
        }
    }

    #[test]
    fn free_name_and_free_page_name_refuse_unsafe_paths() {
        let Ok(index) = Index::new() else {
            return;
        };
        for bad in [
            "../escape.md",
            "a/../../escape.md",
            "/etc/passwd",
            "C:/escape.md",
            "a\\b.md",
        ] {
            assert!(free_name(&index, None, bad).is_none(), "free_name({bad})");
            assert!(
                free_page_name(&index, None, bad).is_none(),
                "free_page_name({bad})"
            );
        }
        assert!(free_name(&index, None, "notes/page.md").is_some());
    }
}
