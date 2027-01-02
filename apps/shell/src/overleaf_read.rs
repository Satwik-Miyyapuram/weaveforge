//! Overleaf read: clones a linked project with git2 and hands back its text files.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::commands::ShellError;
use crate::secrets::Secrets;

/// Shown when no Overleaf token is stored on this machine.
pub const NO_TOKEN: &str =
    "No Overleaf token is stored on this computer. Link the report again to add one.";
/// Shown when the project id is not a safe Overleaf id.
pub const INVALID_PROJECT_ID: &str = "Overleaf project id is invalid.";
/// Shown when the checkout holds more text files than the limit.
pub const FILE_LIMIT: &str = "Overleaf project exceeds the supported file limit.";
/// Shown when a text file or the text in total is over its size limit.
pub const SIZE_LIMIT: &str = "Overleaf project exceeds the supported text size limit.";
/// Shown when a checkout path escapes the checkout folder.
pub const UNSAFE_PATH: &str = "Overleaf checkout contained an unsafe path.";
/// Shown when the checkout directory tree exceeds the maximum nesting depth.
pub const DEPTH_LIMIT: &str = "Overleaf project exceeds the supported folder depth.";
/// The start of the message when the entry file is missing; the file name follows it.
pub const ENTRY_NOT_FOUND: &str = "Entry file not found: ";
/// Shown when Overleaf refuses the token or the project id.
pub const TOKEN_REFUSED: &str =
    "Overleaf refused the token or project id. Check both, then link the report again.";
/// Shown when no free checkout folder name was found in 16 tries.
pub const NO_CHECKOUT: &str = "Could not make a folder for the Overleaf checkout.";
/// Shown when the clone runs past its deadline or downloads more than the byte cap.
pub const CLONE_LIMIT: &str =
    "Reading the Overleaf project took too long or was too large. Try again later.";
/// How long one clone may take, the same order as the other Overleaf git calls.
pub const CLONE_TIMEOUT: Duration = Duration::from_secs(120);

const MAX_CLONE_BYTES: usize = 200_000_000;

const MAX_FILES: usize = 250;
const MAX_DEPTH: usize = 32;
const MAX_FILE_BYTES: u64 = 2_000_000;
const MAX_TOTAL_BYTES: u64 = 20_000_000;
const TEXT_EXTENSIONS: [&str; 7] = ["tex", "bib", "sty", "cls", "txt", "md", "cfg"];
const MAX_ERROR_CHARS: usize = 500;
const REDACTED_URL: &str = "[redacted-url]";

/// One text file of the project.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OverleafFile {
    /// Path from the project root, with `/` separators.
    pub path: String,
    /// The file's text, invalid bytes replaced.
    pub content: String,
}

/// What the page gets (DesktopOverleafSource in apps/web/src/lib/desktop/desktop-bridge.ts).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OverleafSource {
    /// The Overleaf project id, as given.
    pub project_id: String,
    /// The entry file, normalised to a `/` path.
    pub entry_file: String,
    /// Every text file of the project.
    pub files: Vec<OverleafFile>,
    /// The project's page on Overleaf.
    pub overleaf_url: String,
}

/// A checkout folder under the temp dir, removed when dropped.
struct Checkout(PathBuf);

impl Checkout {
    /// A new, empty folder under the temp dir, created here so the name is ours before the clone.
    fn create() -> Result<Self, String> {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        for _ in 0..16 {
            let seq = SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "weaveforge-overleaf-{}-{nanos}-{seq}",
                std::process::id()
            ));
            match dir_builder().create(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error_text(error)),
            }
        }
        Err(NO_CHECKOUT.to_owned())
    }
}

/// Owner-only on unix: the clone holds the token-bearing config.
#[cfg(unix)]
fn dir_builder() -> fs::DirBuilder {
    use std::os::unix::fs::DirBuilderExt as _;
    let mut builder = fs::DirBuilder::new();
    let _ = builder.mode(0o700);
    builder
}

#[cfg(not(unix))]
fn dir_builder() -> fs::DirBuilder {
    fs::DirBuilder::new()
}

impl Drop for Checkout {
    fn drop(&mut self) {
        // Git pack files are read-only, and Windows refuses to delete those.
        crate::util::clear_read_only(&self.0);
        if let Err(error) = fs::remove_dir_all(&self.0)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!(
                "[overleaf-read] failed to remove temporary checkout: {}",
                error.kind()
            );
        }
    }
}

fn error_text<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

/// The clone failure as the page shows it; a refused token or project id is one sentence.
fn git_text(error: &git2::Error) -> String {
    let message = error.message();
    if is_refusal(message) {
        TOKEN_REFUSED.to_owned()
    } else {
        message.to_owned()
    }
}

/// Overleaf refuses a wrong token or id with a 401 that has no WWW-Authenticate
/// header, which WinHTTP reports as unparsable auth schemes, libgit2's own
/// transport as a bare 401 or (on Linux) as authentication it does not support;
/// our callback refuses a second ask (see `credentials`).
fn is_refusal(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    [
        "auth scheme",
        "requires authentication that we do not support",
        "token was refused",
        "status code: 401",
        "status code: 403",
        "authentication replays",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Whether `asked_url` is permitted to receive the Overleaf token for `expected_url`.
/// Requires an exact scheme + host + port match, and only allows `https` (plus explicit loopback
/// `http` when tests clone against a local listener).
#[must_use]
pub fn credential_url_allowed(expected_url: &str, asked_url: &str) -> bool {
    let (Ok(expected), Ok(asked)) = (
        reqwest::Url::parse(expected_url),
        reqwest::Url::parse(asked_url),
    ) else {
        return false;
    };
    let scheme_ok = match expected.scheme() {
        "https" => asked.scheme() == "https",
        "http" => {
            asked.scheme() == "http"
                && matches!(
                    expected.host_str().map(str::to_ascii_lowercase).as_deref(),
                    Some("127.0.0.1" | "localhost" | "[::1]")
                )
        }
        _ => false,
    };
    if !scheme_ok {
        return false;
    }
    let (Some(exp_host), Some(ask_host)) = (expected.host_str(), asked.host_str()) else {
        return false;
    };
    exp_host.eq_ignore_ascii_case(ask_host)
        && expected.port_or_known_default() == asked.port_or_known_default()
}

/// Answers the token once for the expected origin; a second request or origin mismatch is refused
/// so libgit2 does not loop or leak credentials across hosts/schemes.
fn credentials(expected_url: String, token: String) -> git2::RemoteCallbacks<'static> {
    let mut asked = false;
    let mut callbacks = git2::RemoteCallbacks::new();
    let _ = callbacks.credentials(move |url, _user, _kinds| {
        if !credential_url_allowed(&expected_url, url) {
            return Err(git2::Error::from_str("The token was refused."));
        }
        if asked {
            return Err(git2::Error::from_str("The token was refused."));
        }
        asked = true;
        git2::Cred::userpass_plaintext("git", &token)
    });
    callbacks
}

/// Clones `url` shallow into `dest`, with the token as the password for user `git`.
/// The transfer stops once it passes `deadline` or `MAX_CLONE_BYTES`.
fn clone_shallow(
    url: &str,
    token: &str,
    dest: &Path,
    deadline: Instant,
) -> Result<(), git2::Error> {
    let mut fetch = git2::FetchOptions::new();
    let _ = fetch.follow_redirects(git2::RemoteRedirect::None);
    // libgit2's local transport cannot fetch shallow; only network clones are shallow.
    if url.starts_with("http://") || url.starts_with("https://") {
        let _ = fetch.depth(1);
    }
    let mut callbacks = credentials(url.to_owned(), token.to_owned());
    let _ = callbacks.transfer_progress(move |stats| {
        stats.received_bytes() <= MAX_CLONE_BYTES && Instant::now() < deadline
    });
    let _ = fetch.remote_callbacks(callbacks);
    let mut builder = git2::build::RepoBuilder::new();
    let _ = builder.fetch_options(fetch);
    builder.clone(url, dest).map(|_| ())
}

/// The Overleaf id rule: letters, digits, `_` and `-` only, so it is safe in a clone URL.
fn is_project_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The entry file as the TS reader had it: `\` becomes `/`, then one leading `./` goes.
fn normalise_entry(entry: &str) -> String {
    let slashed = entry.replace('\\', "/");
    slashed
        .strip_prefix("./")
        .unwrap_or(slashed.as_str())
        .to_owned()
}

fn is_text(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| TEXT_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

/// The path under `root` with `/` separators; anything outside `root` is refused.
fn relative_path(root: &Path, full: &Path) -> Result<String, String> {
    let relative = full.strip_prefix(root).map_err(|_| UNSAFE_PATH)?;
    let text = relative.to_str().ok_or(UNSAFE_PATH)?.replace('\\', "/");
    if text.is_empty()
        || text.starts_with("../")
        || text.contains("/../")
        || Path::new(&text).is_absolute()
    {
        return Err(UNSAFE_PATH.to_owned());
    }
    Ok(text)
}

/// One text file read whole, its size counted against the limits.
fn read_text(root: &Path, full: &Path, total: &mut u64) -> Result<OverleafFile, String> {
    let size = fs::metadata(full).map_err(error_text)?.len();
    if size > MAX_FILE_BYTES || total.saturating_add(size) > MAX_TOTAL_BYTES {
        return Err(SIZE_LIMIT.to_owned());
    }
    let bytes = fs::read(full).map_err(error_text)?;
    *total = total.saturating_add(size);
    Ok(OverleafFile {
        path: relative_path(root, full)?,
        content: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

/// Walks `dir` for text files; symlinks are not followed, `.git` is skipped, and depth is bounded.
fn visit(
    root: &Path,
    dir: &Path,
    depth: usize,
    files: &mut Vec<OverleafFile>,
    total: &mut u64,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err(DEPTH_LIMIT.to_owned());
    }
    for entry in fs::read_dir(dir).map_err(error_text)? {
        let entry = entry.map_err(error_text)?;
        let full = entry.path();
        let kind = entry.file_type().map_err(error_text)?;
        if kind.is_dir() {
            if entry.file_name().to_str() != Some(".git") {
                visit(root, &full, depth + 1, files, total)?;
            }
            continue;
        }
        if kind.is_file() && is_text(&full) {
            if files.len() >= MAX_FILES {
                return Err(FILE_LIMIT.to_owned());
            }
            files.push(read_text(root, &full, total)?);
        }
    }
    Ok(())
}

/// Every text file under `root`: relative paths with `/`, `.git` skipped, sorted by path.
///
/// # Errors
/// Returns the page-safe limit message when there are too many files, too much text, or too deep nesting.
pub fn collect_text_files(root: &Path) -> Result<Vec<OverleafFile>, String> {
    let mut files = Vec::new();
    let mut total = 0_u64;
    visit(root, root, 0, &mut files, &mut total)?;
    // Close to the TS `localeCompare`: case-insensitive first, then exact.
    files.sort_by(|a, b| {
        a.path
            .to_lowercase()
            .cmp(&b.path.to_lowercase())
            .then_with(|| a.path.cmp(&b.path))
    });
    Ok(files)
}

/// Validates the id, shallow-clones `url` into a fresh folder, collects the files and checks the entry file. The folder is removed on every path.
///
/// # Errors
/// Returns the raw message (not yet redacted) when the id is invalid, the clone fails, a limit is hit or the entry file is missing.
pub async fn read_project(
    url: &str,
    project_id: &str,
    entry_file: &str,
    token: &str,
) -> Result<OverleafSource, String> {
    read_project_within(url, project_id, entry_file, token, CLONE_TIMEOUT).await
}

/// `read_project` with its own clone deadline. A clone that stalls with no
/// progress is answered with `CLONE_LIMIT` at the deadline; its blocking thread
/// ends, and removes the checkout, when the connection fails.
///
/// # Errors
/// As `read_project`, plus `CLONE_LIMIT` past `limit` or the byte cap.
pub async fn read_project_within(
    url: &str,
    project_id: &str,
    entry_file: &str,
    token: &str,
    limit: Duration,
) -> Result<OverleafSource, String> {
    if !is_project_id(project_id) {
        return Err(INVALID_PROJECT_ID.to_owned());
    }
    let (url, token) = (url.to_owned(), token.to_owned());
    let (id, entry) = (project_id.to_owned(), normalise_entry(entry_file));
    let deadline = Instant::now() + limit;
    // Clone, collect and the checkout's drop all run on the blocking pool, not the async thread.
    let read =
        tokio::task::spawn_blocking(move || read_blocking(&url, &token, &id, entry, deadline));
    match tokio::time::timeout(limit, read).await {
        Ok(joined) => joined.map_err(error_text)?,
        Err(_) => Err(CLONE_LIMIT.to_owned()),
    }
}

/// The blocking half of read_project; the checkout folder is removed before this returns.
fn read_blocking(
    url: &str,
    token: &str,
    project_id: &str,
    entry: String,
    deadline: Instant,
) -> Result<OverleafSource, String> {
    let checkout = Checkout::create()?;
    clone_shallow(url, token, &checkout.0, deadline).map_err(|error| {
        if error.code() == git2::ErrorCode::User {
            CLONE_LIMIT.to_owned()
        } else {
            git_text(&error)
        }
    })?;
    let files = collect_text_files(&checkout.0)?;
    if !files.iter().any(|file| file.path == entry) {
        return Err(format!("{ENTRY_NOT_FOUND}{entry}"));
    }
    Ok(OverleafSource {
        project_id: project_id.to_owned(),
        entry_file: entry,
        files,
        overleaf_url: format!("https://www.overleaf.com/project/{project_id}"),
    })
}

/// The message the page sees: the token and URL passwords removed, at most 500 characters.
#[must_use]
pub fn safe_error(message: &str, token: &str) -> String {
    // The same marker as the TS safeOverleafError.
    let redacted = if token.is_empty() {
        message.to_string()
    } else {
        message.replace(token, "[redacted]")
    };
    strip_url_credentials(&redacted)
        .chars()
        .take(MAX_ERROR_CHARS)
        .collect()
}

/// Each `http(s)://` run loses its username and password, as the TS regex does: from the scheme to the next whitespace.
fn strip_url_credentials(text: &str) -> String {
    text.split_inclusive(char::is_whitespace)
        .map(|piece| {
            let word = piece.trim_end();
            let gap = piece.get(word.len()..).unwrap_or("");
            match scheme_start(word) {
                Some(at) => format!(
                    "{}{}{gap}",
                    word.get(..at).unwrap_or(""),
                    clean_url(word.get(at..).unwrap_or(""))
                ),
                None => format!("{word}{gap}"),
            }
        })
        .collect()
}

/// Byte offset of the first `http://` or `https://` in `word`, ignoring ASCII case.
fn scheme_start(word: &str) -> Option<usize> {
    let lower = word.to_ascii_lowercase();
    ["http://", "https://"]
        .into_iter()
        .filter_map(|scheme| lower.find(scheme))
        .min()
}

/// `url` (which starts with a scheme) with its credentials removed; one that does not parse becomes `[redacted-url]`.
fn clean_url(url: &str) -> String {
    match reqwest::Url::parse(url) {
        Ok(mut url) => {
            let _ = url.set_username("");
            let _ = url.set_password(None);
            url.to_string()
        }
        Err(_) => REDACTED_URL.to_owned(),
    }
}

/// Reads `overleaf-token` from `secrets`, then reads the project from its Overleaf git URL. Every failure comes back redacted.
///
/// # Errors
/// Returns `INVALID_PROJECT_ID` for a bad id (checked first, so a bad link is
/// not blamed on sign-in), `NO_TOKEN` when nothing is stored, otherwise the
/// page-safe message of the failure.
pub async fn overleaf_read_with(
    secrets: &Secrets,
    project_id: String,
    entry_file: String,
) -> Result<OverleafSource, String> {
    if !is_project_id(&project_id) {
        return Err(INVALID_PROJECT_ID.to_owned());
    }
    let stored = secrets
        .queued(|s| s.read("overleaf-token"))
        .await
        .map_err(error_text)?;
    let Some(token) = stored.filter(|t| !t.is_empty()) else {
        return Err(NO_TOKEN.to_owned());
    };
    let url = format!("https://git.overleaf.com/{project_id}");
    read_project(&url, &project_id, &entry_file, &token)
        .await
        .map_err(|raw| safe_error(&raw, &token))
}

/// The LaTeX source of one linked Overleaf project, cloned on this machine with the stored token.
///
/// # Errors
/// Returns the page-safe message when no token is stored, the id is invalid, or the clone or read fails.
#[tauri::command]
#[specta::specta]
pub async fn overleaf_read(
    secrets: tauri::State<'_, Secrets>,
    project_id: String,
    entry_file: String,
) -> Result<OverleafSource, ShellError> {
    overleaf_read_with(secrets.inner(), project_id, entry_file)
        .await
        .map_err(ShellError::from)
}
