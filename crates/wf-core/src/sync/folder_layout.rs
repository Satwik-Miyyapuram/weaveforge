//! Where each entity lives in the workspace folder. Port of
//! `packages/core/src/workspace/parts-1.ts`. Slug and id lengths count
//! UTF-16 units, as the TypeScript does.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::search::js_text::{is_letter_or_number, utf16_len};

/// Bookkeeping directory inside a project (or the root).
pub const WORKSPACE_META_DIR: &str = ".weaveforge";

/// Asset tree shared by every project: `assets/<scope>/...`.
pub const ASSET_DIR: &str = "assets";

/// A paper's PDF copies, relative to its project.
pub const PAPER_PDF_DIR: &str = "papers/pdf";

/// A paper's full-text HTML copies, relative to its project.
pub const PAPER_HTML_DIR: &str = "papers/html";

/// Longest slug, in UTF-16 units.
const SLUG_MAX_UTF16: usize = 80;

/// Kinds of entity the folder holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceEntityType {
    /// A note.
    VaultPage,
    /// An ink note: a note whose strokes sit beside it.
    InkPage,
    /// A paper.
    Paper,
    /// A reading list.
    ReadingList,
    /// A report section.
    ReportSection,
    /// An experiment.
    Experiment,
    /// A milestone.
    Milestone,
    /// A dated logbook entry.
    LogEntry,
}

impl WorkspaceEntityType {
    /// The type's name as the TypeScript spells it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::VaultPage => "vault_page",
            Self::InkPage => "ink_page",
            Self::Paper => "paper",
            Self::ReadingList => "reading_list",
            Self::ReportSection => "report_section",
            Self::Experiment => "experiment",
            Self::Milestone => "milestone",
            Self::LogEntry => "log_entry",
        }
    }
}

/// Top-level directory per entity type.
pub const ENTITY_DIRS: &[(WorkspaceEntityType, &str)] = &[
    (WorkspaceEntityType::VaultPage, "notes"),
    // Same tree and link table as a note; only the body differs.
    (WorkspaceEntityType::InkPage, "notes"),
    (WorkspaceEntityType::Paper, "papers"),
    (WorkspaceEntityType::ReadingList, "reading-lists"),
    (WorkspaceEntityType::ReportSection, "report"),
    (WorkspaceEntityType::Experiment, "experiments"),
    (WorkspaceEntityType::Milestone, "plan"),
    (WorkspaceEntityType::LogEntry, "logbook"),
];

/// The kind spelled into the filename: `methods--a1b2c3.note.md`.
///
/// A hint only: frontmatter and the directory decide what a file is.
pub const KIND_SUFFIX: &[(WorkspaceEntityType, &str)] = &[
    (WorkspaceEntityType::VaultPage, "note"),
    // `.ink.md`: still markdown; the strokes are in the `<name>.ink/` folder beside it.
    (WorkspaceEntityType::InkPage, "ink"),
    (WorkspaceEntityType::Paper, "paper"),
    (WorkspaceEntityType::ReadingList, "list"),
    (WorkspaceEntityType::ReportSection, "report"),
    (WorkspaceEntityType::Experiment, "experiment"),
    (WorkspaceEntityType::Milestone, "milestone"),
    (WorkspaceEntityType::LogEntry, "log"),
];

/// The directory name for an entity type, from `ENTITY_DIRS`.
#[must_use]
pub fn entity_dir_name(entity: WorkspaceEntityType) -> &'static str {
    ENTITY_DIRS
        .iter()
        .find(|(t, _)| *t == entity)
        .map_or("", |(_, name)| *name)
}

/// The kind suffix for an entity type, from `KIND_SUFFIX`.
#[must_use]
pub fn kind_suffix(entity: WorkspaceEntityType) -> &'static str {
    KIND_SUFFIX
        .iter()
        .find(|(t, _)| *t == entity)
        .map_or("", |(_, suffix)| *suffix)
}

fn type_for_suffix(suffix: &str) -> Option<WorkspaceEntityType> {
    KIND_SUFFIX
        .iter()
        .find(|(_, s)| *s == suffix)
        .map(|(t, _)| *t)
}

/// `[a-z_]+`, the shape the TypeScript regex accepts for a kind.
fn is_kind_token(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c == '_')
}

/// The type a path's suffix claims, or `None` when it carries none.
#[must_use]
pub fn parse_kind_suffix(path: &str) -> Option<WorkspaceEntityType> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let (_, kind) = name.strip_suffix(".md")?.rsplit_once('.')?;
    if is_kind_token(kind) {
        type_for_suffix(kind)
    } else {
        None
    }
}

/// The filename with its kind suffix and extension removed. A trailing
/// segment that is not a known kind stays part of the title.
#[must_use]
pub fn strip_kind_suffix(name: &str) -> String {
    let stem = name.strip_suffix(".md").unwrap_or(name);
    match stem.rsplit_once('.') {
        Some((head, kind)) if is_kind_token(kind) && type_for_suffix(kind).is_some() => {
            head.to_owned()
        }
        _ => stem.to_owned(),
    }
}

/// Combining marks U+0300..=U+036F, dropped after NFKD.
fn is_combining_mark(ch: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&ch)
}

/// NFKD, marks dropped, each run of non-letters or non-numbers as one `-`,
/// dashes trimmed at both ends.
fn fold_separators(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    let mut in_gap = false;
    for ch in title.nfkd().filter(|c| !is_combining_mark(*c)) {
        if is_letter_or_number(ch) {
            out.push(ch);
            in_gap = false;
        } else if !in_gap {
            out.push('-');
            in_gap = true;
        }
    }
    out.trim_matches('-').to_owned()
}

/// The longest prefix of at most `max` UTF-16 units. A char that would
/// straddle the cut is dropped whole, so no surrogate is left alone.
fn truncate_utf16(s: &str, max: usize) -> &str {
    if utf16_len(s) <= max {
        return s;
    }
    let mut units = 0;
    for (at, ch) in s.char_indices() {
        units += ch.len_utf16();
        if units > max {
            return s.get(..at).unwrap_or("");
        }
    }
    s
}

/// `CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`, lowercase.
fn is_windows_reserved(slug: &str) -> bool {
    if matches!(slug, "con" | "prn" | "aux" | "nul") {
        return true;
    }
    slug.strip_prefix("com")
        .or_else(|| slug.strip_prefix("lpt"))
        .is_some_and(|digit| digit.len() == 1 && digit.chars().all(|c| ('1'..='9').contains(&c)))
}

/// Filesystem-safe, human-readable slug. `fallback` when nothing is left.
/// Reserved Windows device names get a `-file` suffix, so the folder
/// round-trips on Windows.
#[must_use]
pub fn slug_for(title: &str, fallback: &str) -> String {
    let lower = fold_separators(title).to_lowercase();
    // Dashes are trimmed before the cut, as in the TS, so a cut can leave one.
    let slug = truncate_utf16(&lower, SLUG_MAX_UTF16);
    if slug.is_empty() {
        return fallback.to_owned();
    }
    if is_windows_reserved(slug) {
        format!("{slug}-file")
    } else {
        slug.to_owned()
    }
}

/// Characters Windows forbids in a file name, plus control characters.
fn is_invalid_file_char(ch: char) -> bool {
    matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control()
}

/// Readable file name for an item: case and spaces kept, forbidden characters become `-`,
/// trailing dots and spaces dropped. A reserved device name gets a `-` so Windows accepts it.
#[must_use]
pub fn item_file_name(title: &str) -> String {
    let replaced: String = title
        .chars()
        .map(|ch| if is_invalid_file_char(ch) { '-' } else { ch })
        .collect();
    let trimmed = replaced.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        return "Untitled".to_owned();
    }
    // The device name is the part before the first dot, as Windows reads it.
    let stem = trimmed.split('.').next().unwrap_or(trimmed);
    if is_windows_reserved(&stem.to_lowercase()) {
        format!("{trimmed}-")
    } else {
        trimmed.to_owned()
    }
}

/// `base` + `suffix` if free, else `base 2` + `suffix`, `base 3` + `suffix`, ...
/// `taken` must compare case-insensitively, since the filesystem does.
#[must_use]
pub fn free_name(base: &str, suffix: &str, taken: impl Fn(&str) -> bool) -> String {
    let first = format!("{base}{suffix}");
    if !taken(&first) {
        return first;
    }
    let mut n = 2;
    loop {
        let candidate = format!("{base} {n}{suffix}");
        if !taken(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Short id suffix used to break slug collisions inside one directory.
#[must_use]
pub fn id_suffix(id: &str) -> String {
    let kept: String = id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(6)
        .collect();
    if kept.is_empty() {
        "x".to_owned()
    } else {
        kept
    }
}

/// The project a run is scoped to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceProject {
    /// Stable project id; only its ASCII alphanumerics reach the folder name.
    pub id: String,
    /// Display name, slugged into the folder name.
    pub name: String,
}

/// The folder name for a project: its slug, with no id in it (0.9.9).
#[must_use]
pub fn project_dir(project: &WorkspaceProject) -> String {
    slug_for(&project.name, "project")
}

/// The top-level directory for an entity type, inside a project when given one.
#[must_use]
pub fn entity_dir(entity: WorkspaceEntityType, project_root: &str) -> String {
    let name = entity_dir_name(entity);
    if project_root.is_empty() {
        name.to_owned()
    } else {
        format!("{project_root}/{name}")
    }
}

/// A project's own bookkeeping directory.
#[must_use]
pub fn project_meta_dir(project_root: &str) -> String {
    format!("{project_root}/{WORKSPACE_META_DIR}")
}

/// One node of a tree entity. An empty `parent_id` counts as no parent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderNode {
    /// Node id.
    pub id: String,
    /// Title, slugged into the file or folder name.
    pub title: String,
    /// Parent node id, if any.
    pub parent_id: Option<String>,
}

fn parent_of(node: &FolderNode) -> Option<&str> {
    node.parent_id.as_deref().filter(|p| !p.is_empty())
}

fn child_counts(nodes: &[FolderNode]) -> HashMap<&str, usize> {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for node in nodes {
        if let Some(parent) = parent_of(node) {
            *counts.entry(parent).or_insert(0) += 1;
        }
    }
    counts
}

/// Slugs, lookup and memoised directories for one `tree_paths` call.
struct TreeLayout<'a> {
    root: String,
    by_id: HashMap<&'a str, &'a FolderNode>,
    slug_of: HashMap<&'a str, String>,
    dir_cache: HashMap<&'a str, String>,
}

impl<'a> TreeLayout<'a> {
    /// Slugs are unique per parent; a collision gets `-2`, `-3`, ... (never an id).
    fn new(nodes: &'a [FolderNode], root: String) -> Self {
        let by_id: HashMap<&str, &FolderNode> = nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        let mut used_per_parent: HashMap<&str, HashSet<String>> = HashMap::new();
        let mut slug_of: HashMap<&str, String> = HashMap::new();
        for node in nodes {
            let used = used_per_parent
                .entry(parent_of(node).unwrap_or(""))
                .or_default();
            let slug = numbered(used, slug_for(&node.title, "untitled"));
            let _ = used.insert(slug.clone());
            let _ = slug_of.insert(node.id.as_str(), slug);
        }
        // A child whose slug equals its folder-note parent's slug would land
        // on the parent's file. Give the child the next free number, and check
        // again: a renumbered parent can now match one of its own children.
        // Bounded, so a corrupted parent cycle cannot loop forever.
        for _ in 0..=nodes.len() {
            let clashes: HashSet<&str> = nodes
                .iter()
                .filter(|n| {
                    parent_of(n)
                        .filter(|p| *p != n.id)
                        .and_then(|p| slug_of.get(p))
                        == slug_of.get(n.id.as_str())
                })
                .map(|n| n.id.as_str())
                .collect();
            if clashes.is_empty() {
                break;
            }
            // Top-down: a child waits until its renumbered parent has its new
            // slug, so it is not renamed needlessly. A cycle has no top: rename all.
            let mut ready: Vec<&str> = nodes
                .iter()
                .map(|n| n.id.as_str())
                .filter(|id| clashes.contains(id))
                .filter(|id| {
                    by_id
                        .get(id)
                        .and_then(|n| parent_of(n))
                        .is_none_or(|p| !clashes.contains(p))
                })
                .collect();
            if ready.is_empty() {
                ready = nodes
                    .iter()
                    .map(|n| n.id.as_str())
                    .filter(|id| clashes.contains(id))
                    .collect();
            }
            for id in ready {
                let used = used_per_parent
                    .entry(by_id.get(id).and_then(|n| parent_of(n)).unwrap_or(""))
                    .or_default();
                let slug = numbered(used, slug_of[id].clone());
                let _ = used.insert(slug.clone());
                let _ = slug_of.insert(id, slug);
            }
        }
        Self {
            root,
            by_id,
            slug_of,
            dir_cache: HashMap::new(),
        }
    }

    fn slug(&self, node: &FolderNode) -> String {
        self.slug_of
            .get(node.id.as_str())
            .cloned()
            .unwrap_or_default()
    }

    /// The directory a node's children live in. A corrupted parent chain
    /// (a cycle) stops at the root rather than looping.
    fn dir_for(&mut self, node: &'a FolderNode, seen: &mut HashSet<&'a str>) -> String {
        if let Some(cached) = self.dir_cache.get(node.id.as_str()) {
            return cached.clone();
        }
        if !seen.insert(node.id.as_str()) {
            return self.root.clone();
        }
        let parent = parent_of(node).and_then(|p| self.by_id.get(p).copied());
        let parent_dir = match parent {
            Some(parent) => self.dir_for(parent, seen),
            None => self.root.clone(),
        };
        let dir = format!("{parent_dir}/{}", self.slug(node));
        let _ = self.dir_cache.insert(node.id.as_str(), dir.clone());
        dir
    }
}

/// `slug` when no sibling has it, else the first free `slug-N` (N from 2).
fn numbered(used: &HashSet<String>, slug: String) -> String {
    if !used.contains(&slug) {
        return slug;
    }
    (2..)
        .map(|n| format!("{slug}-{n}"))
        .find(|s| !used.contains(s))
        .unwrap_or(slug)
}

/// Path for one node. A node with children is a folder note: a directory
/// holding a same-named file for its own body, as Obsidian lays it out.
fn node_path<'a>(
    layout: &mut TreeLayout<'a>,
    node: &'a FolderNode,
    has_children: bool,
    ext: &str,
) -> String {
    let slug = layout.slug(node);
    let parent = parent_of(node).and_then(|p| layout.by_id.get(p).copied());
    let parent_dir = match parent {
        Some(parent) => layout.dir_for(parent, &mut HashSet::new()),
        None => layout.root.clone(),
    };
    if has_children {
        format!("{}/{slug}{ext}", layout.dir_for(node, &mut HashSet::new()))
    } else {
        format!("{parent_dir}/{slug}{ext}")
    }
}

/// `(node id, path)` for every id, in first-seen order. A repeated id keeps
/// its first position and its last path, as the TypeScript `Map` does.
#[must_use]
pub fn tree_paths(
    nodes: &[FolderNode],
    entity: WorkspaceEntityType,
    project_root: &str,
) -> Vec<(String, String)> {
    let ext = format!(".{}.md", kind_suffix(entity));
    let counts = child_counts(nodes);
    let mut layout = TreeLayout::new(nodes, entity_dir(entity, project_root));
    let mut out: Vec<(String, String)> = Vec::with_capacity(nodes.len());
    let mut position: HashMap<&str, usize> = HashMap::new();
    for node in nodes {
        let has_children = counts.get(node.id.as_str()).is_some_and(|n| *n > 0);
        let path = node_path(&mut layout, node, has_children, &ext);
        match position
            .get(node.id.as_str())
            .and_then(|&at| out.get_mut(at))
        {
            Some(entry) => entry.1 = path,
            None => {
                let _ = position.insert(node.id.as_str(), out.len());
                out.push((node.id.clone(), path));
            }
        }
    }
    out
}

/// Flat path for a non-tree entity, with no id in the name; an id ending in `.md` is already that path.
#[must_use]
pub fn flat_path(entity: WorkspaceEntityType, id: &str, title: &str, project_root: &str) -> String {
    if id.ends_with(".md") {
        return id.to_owned();
    }
    format!(
        "{}/{}.{}.md",
        entity_dir(entity, project_root),
        slug_for(title, "untitled"),
        kind_suffix(entity),
    )
}

/// Logbook is dated, not titled: `logbook/2026/03/2026-03-14.log.md`; an id ending in `.md` is already that path.
#[must_use]
pub fn log_path(id: &str, entry_date: &str, project_root: &str) -> String {
    if id.ends_with(".md") {
        return id.to_owned();
    }
    let mut parts = entry_date.split('-');
    let year = parts.next().unwrap_or("unknown");
    let month = parts.next().unwrap_or("00");
    format!(
        "{}/{year}/{month}/{entry_date}.{}.md",
        entity_dir(WorkspaceEntityType::LogEntry, project_root),
        kind_suffix(WorkspaceEntityType::LogEntry),
    )
}

/// `path` with ` n` after its name's stem, the whole kind suffix kept:
/// `logbook/2026/03/2026-03-14.log.md` -> `.../2026-03-14 2.log.md`. Unlike
/// [`numbered_path`], which keeps only `.paper.md` whole, it splits at the name's
/// first dot, so it is for generated item paths, not user file names.
#[must_use]
pub fn numbered_item_path(path: &str, n: u32) -> String {
    let name_at = path.rfind('/').map_or(0, |i| i + 1);
    let stem_end = path[name_at..]
        .find('.')
        .map_or(path.len(), |i| name_at + i);
    let (stem, ext) = path.split_at(stem_end);
    format!("{stem} {n}{ext}")
}

/// One path per id, no two alike: file names carry no id, so rows on one path
/// (same-day log entries, same-title papers) take ` 2`, ` 3`, ... An id that is
/// already a path (`*.md`) claims first; the rest claim in id order, so the result
/// does not depend on row order. A repeated id keeps the path it claimed first.
#[must_use]
pub fn distinct_paths<'a>(
    rows: impl IntoIterator<Item = (&'a str, String)>,
) -> HashMap<String, String> {
    let mut rows: Vec<(&str, String)> = rows.into_iter().collect();
    rows.sort_by(|a, b| (!a.0.ends_with(".md"), a.0).cmp(&(!b.0.ends_with(".md"), b.0)));
    let mut taken: HashSet<String> = HashSet::new();
    let mut out = HashMap::new();
    for (id, path) in rows {
        if out.contains_key(id) {
            continue;
        }
        // Case-blind: on Windows and macOS `A.md` and `a.md` are one file.
        let free = if taken.contains(&path.to_lowercase()) {
            (2..)
                .map(|n| numbered_item_path(&path, n))
                .find(|candidate| !taken.contains(&candidate.to_lowercase()))
                .unwrap_or(path)
        } else {
            path
        };
        let _ = taken.insert(free.to_lowercase());
        let _ = out.insert(id.to_owned(), free);
    }
    out
}

/// Which tree an asset belongs to under `assets/`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AssetScope {
    /// Note assets.
    Notes,
    /// Paper assets.
    Papers,
    /// Report assets.
    Report,
}

impl AssetScope {
    /// The directory name under `assets/`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Notes => "notes",
            Self::Papers => "papers",
            Self::Report => "report",
        }
    }
}

/// The file beside an id-less paper, whose id is its `.paper.md` path: `x.paper.md` -> `x.<ext>`.
fn beside_paper(paper_id: &str, ext: &str) -> Option<String> {
    paper_id
        .strip_suffix(".paper.md")
        .map(|stem| format!("{stem}.{ext}"))
}

/// `papers/pdf/<paperId>.pdf` inside a project, or `x.pdf` beside an id-less paper's `x.paper.md`.
#[must_use]
pub fn paper_pdf_path(paper_id: &str, project_root: &str) -> String {
    if let Some(path) = beside_paper(paper_id, "pdf") {
        return path;
    }
    format!(
        "{}/pdf/{paper_id}.pdf",
        entity_dir(WorkspaceEntityType::Paper, project_root)
    )
}

/// `papers/html/<paperId>.html` inside a project, or `x.html` beside an id-less paper.
#[must_use]
pub fn paper_html_path(paper_id: &str, project_root: &str) -> String {
    if let Some(path) = beside_paper(paper_id, "html") {
        return path;
    }
    format!(
        "{}/html/{paper_id}.html",
        entity_dir(WorkspaceEntityType::Paper, project_root)
    )
}

/// `assets/<scope>/<storage path>`. The storage path keeps its owner and
/// entity segments so two notes' `diagram.png` do not collide.
#[must_use]
pub fn asset_path(scope: AssetScope, storage_path: &str) -> String {
    format!("{ASSET_DIR}/{}/{storage_path}", scope.as_str())
}

/// The folder segments of a picked file's path: backslashes read as separators, empty segments
/// dropped, then the first segment (the picked root, which folder pickers include) and the file
/// name removed (TS `folderSegments` in `vault/application/import-notes.ts`).
fn folder_segments(relative_path: &str) -> Vec<String> {
    let normalized = relative_path.replace('\\', "/");
    let parts: Vec<&str> = normalized
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    if parts.len() < 2 {
        return Vec::new();
    }
    parts[1..parts.len() - 1]
        .iter()
        .map(|part| (*part).to_owned())
        .collect()
}

/// The folder key of one file: its folder segments joined with `/`, empty for a file at the root.
#[must_use]
pub fn folder_key(relative_path: &str) -> String {
    folder_segments(relative_path).join("/")
}

/// Every folder that holds, or leads to, one of the files: each prefix of each file's folder path,
/// distinct, shallowest first so a parent is made before its children. Ties keep first-seen order.
#[must_use]
pub fn folder_keys(relative_paths: &[String]) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut keys: Vec<String> = Vec::new();
    for path in relative_paths {
        let segments = folder_segments(path);
        for end in 1..=segments.len() {
            let key = segments[..end].join("/");
            if seen.insert(key.clone()) {
                keys.push(key);
            }
        }
    }
    keys.sort_by_key(|key| key.split('/').count());
    keys
}

/// The title a note's file path gives: the last segment without `.md`, its `.note` or `.ink`
/// kind suffix and its `--id` suffix, trimmed. `Untitled` when nothing is left.
#[must_use]
pub fn folder_title_from_path(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let name = name.strip_suffix(".md").unwrap_or(name);
    let name = name
        .strip_suffix(".note")
        .or_else(|| name.strip_suffix(".ink"))
        .unwrap_or(name);
    let title = strip_id_suffix(name).trim_matches(crate::search::js_text::is_js_whitespace);
    if title.is_empty() {
        "Untitled".to_owned()
    } else {
        title.to_owned()
    }
}

/// `name` without a trailing `--` plus 1 to 8 ASCII alphanumerics (the JS `/--[A-Za-z0-9]{1,8}$/`).
/// Only the last `--` can qualify: an earlier one is followed by that `--`, which has a dash.
fn strip_id_suffix(name: &str) -> &str {
    match name.rfind("--") {
        Some(at) => {
            let tail = &name[at + 2..];
            if (1..=8).contains(&tail.len()) && tail.bytes().all(|b| b.is_ascii_alphanumeric()) {
                &name[..at]
            } else {
                name
            }
        }
        None => name,
    }
}

/// Whether a folder's child names show a project folder: an entity dir or the `.weaveforge` meta
/// dir the mirror writes. A user folder that only shares the `--id6` name holds neither.
#[must_use]
pub fn holds_project_layout(children: &[String]) -> bool {
    children
        .iter()
        .any(|name| name == WORKSPACE_META_DIR || ENTITY_DIRS.iter().any(|(_, dir)| name == dir))
}

/// Settings file of a workspace.
pub const SETTINGS_PATH: &str = ".weaveforge/settings.json";

/// Workspace identity file.
pub const WORKSPACE_JSON_PATH: &str = ".weaveforge/workspace.json";

/// This device's local settings; never synced.
pub const DEVICE_SETTINGS_PATH: &str = ".weaveforge/local/device.json";

/// Trash folder for removed files, one dated subfolder per day.
pub const TRASH_DIR: &str = ".weaveforge/trash";

/// Splits `rel` into the path before its extension and the extension (dot included).
/// Only the last `.` of the file name counts; a leading dot is not an extension.
fn split_extension(rel: &str) -> (&str, &str) {
    let dir_end = rel.rfind('/').map_or(0, |i| i + 1);
    match rel[dir_end..].rfind('.') {
        Some(i) if i > 0 => (&rel[..dir_end + i], &rel[dir_end + i..]),
        _ => (rel, ""),
    }
}

/// Extensions of two parts that name a kind; a sidecar drops the whole of it.
const COMPOUND_EXTENSIONS: [&str; 1] = [".paper.md"];

/// [`split_extension`], but a compound extension stays whole: `x.paper.md` -> (`x`, `.paper.md`).
fn split_kind_extension(rel: &str) -> (&str, &str) {
    COMPOUND_EXTENSIONS
        .iter()
        .find_map(|ext| {
            rel.strip_suffix(ext)
                .filter(|stem| !stem.ends_with('/') && !stem.is_empty())
                .map(|stem| (stem, *ext))
        })
        .unwrap_or_else(|| split_extension(rel))
}

/// `rel` without its extension, a compound one (`x.paper.md` -> `x`) included.
fn sidecar_stem(rel: &str) -> &str {
    split_kind_extension(rel).0
}

/// Sidecar annotations file for a paper, by the paper's own name:
/// `p/papers/x.pdf` or `p/papers/x.paper.md` -> `p/papers/x.annotations.json`.
#[must_use]
pub fn annotations_path(paper_rel: &str) -> String {
    format!("{}.annotations.json", sidecar_stem(paper_rel))
}

/// Sidecar pins file for a paper: `p/papers/x.pdf` -> `p/papers/x.pins.json`.
#[must_use]
pub fn pins_path(paper_rel: &str) -> String {
    format!("{}.pins.json", split_extension(paper_rel).0)
}

/// Sidecar comments file for an item: `p/notes/x.md` -> `p/notes/x.comments.json`,
/// `p/papers/x.paper.md` -> `p/papers/x.comments.json`.
#[must_use]
pub fn comments_path(item_rel: &str) -> String {
    format!("{}.comments.json", sidecar_stem(item_rel))
}

/// Metrics chunk of one run and batch inside an experiment folder.
#[must_use]
pub fn metrics_chunk_path(experiment_dir: &str, run: &str, batch_id: &str) -> String {
    format!("{experiment_dir}/metrics/{run}/{batch_id}.csv")
}

/// AI audit chunk for one month and batch.
#[must_use]
pub fn ai_audit_chunk_path(year_month: &str, batch_id: &str) -> String {
    format!(".weaveforge/ai/audit/{year_month}/{batch_id}.jsonl")
}

/// The Overleaf link file of a project; the root when `project_dir` is empty.
#[must_use]
pub fn overleaf_path(project_dir: &str) -> String {
    if project_dir.is_empty() {
        ".overleaf.json".to_owned()
    } else {
        format!("{project_dir}/.overleaf.json")
    }
}

/// Extensions of two parts a conflict copy keeps whole, so the copy keeps its kind.
const CONFLICT_KIND_EXTENSIONS: [&str; 4] =
    [".note.md", ".paper.md", ".ink.md", ".annotations.json"];

/// Name of the `n`th conflict copy made on `day` (`YYYY-MM-DD`), the one scheme every
/// conflict copy uses: `dir/name.ext` -> `dir/name (conflict 2026-12-02).ext`, and from
/// `n = 2` on `dir/name (conflict 2026-12-02 2).ext`. A kind extension stays whole.
#[must_use]
pub fn conflict_copy_path(rel: &str, day: &str, n: u32) -> String {
    let (stem, ext) = CONFLICT_KIND_EXTENSIONS
        .iter()
        .find_map(|ext| {
            rel.strip_suffix(ext)
                .filter(|stem| !stem.ends_with('/') && !stem.is_empty())
                .map(|stem| (stem, *ext))
        })
        .unwrap_or_else(|| split_extension(rel));
    if n <= 1 {
        format!("{stem} (conflict {day}){ext}")
    } else {
        format!("{stem} (conflict {day} {n}){ext}")
    }
}

/// Name of the `n`th copy of a file; `n <= 1` keeps the name: `a/b.md`, 2 -> `a/b 2.md`.
/// A compound extension stays whole, so the copy keeps its kind: `x.paper.md` -> `x 2.paper.md`.
#[must_use]
pub fn numbered_path(rel: &str, n: u32) -> String {
    if n <= 1 {
        return rel.to_owned();
    }
    let (stem, ext) = split_kind_extension(rel);
    format!("{stem} {n}{ext}")
}

/// Where a removed file goes: `.weaveforge/trash/<date>/<rel>`.
#[must_use]
pub fn trash_path(rel: &str, date: &str) -> String {
    format!("{TRASH_DIR}/{date}/{rel}")
}

/// [`trash_path`] for a `rel` that is a safe workspace path, so the result
/// stays inside the trash (F97-P2-14).
///
/// # Errors
/// [`UnsafePath`](crate::workspace::UnsafePath) when `rel` is empty, absolute,
/// drive-prefixed or climbs out with `..`.
pub fn checked_trash_path(rel: &str, date: &str) -> Result<String, crate::workspace::UnsafePath> {
    let rel = crate::workspace::safe_workspace_path(rel)?;
    Ok(trash_path(&rel, date))
}

/// Compact UTC stamp for file names: `2026-11-18T10:15:02.123Z` -> `20261118T101502Z`.
#[must_use]
pub fn compact_stamp(ms: i64) -> String {
    let iso = crate::sync::instant::format_instant(ms);
    let base: String = iso
        .chars()
        .take(19)
        .filter(|c| !matches!(c, '-' | ':'))
        .collect();
    format!("{base}Z")
}

/// UTC day for folder names: `2026-11-18`.
#[must_use]
pub fn day_stamp(ms: i64) -> String {
    crate::sync::instant::format_instant(ms)
        .chars()
        .take(10)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_path_uses_a_path_id_as_is() {
        let id = "proj/experiments/ROME sweep.experiment.md";
        assert_eq!(
            flat_path(WorkspaceEntityType::Experiment, id, "ROME sweep", "proj"),
            id
        );
    }

    #[test]
    fn log_path_uses_a_path_id_as_is() {
        let id = "logbook/2026/03/2026-03-14.log.md";
        assert_eq!(log_path(id, "2026-03-14", ""), id);
    }

    #[test]
    fn item_file_name_keeps_plain_title() {
        assert_eq!(item_file_name("Meeting Notes"), "Meeting Notes");
    }

    #[test]
    fn item_file_name_replaces_invalid_characters() {
        assert_eq!(item_file_name("Why: how?"), "Why- how-");
    }

    #[test]
    fn item_file_name_trims_trailing_dots_and_spaces() {
        assert_eq!(item_file_name("Plan. "), "Plan");
    }

    #[test]
    fn item_file_name_suffixes_reserved_names() {
        assert_eq!(item_file_name("con"), "con-");
        assert_eq!(item_file_name("Com1"), "Com1-");
    }

    #[test]
    fn item_file_name_empty_is_untitled() {
        assert_eq!(item_file_name(""), "Untitled");
        assert_eq!(item_file_name(" . "), "Untitled");
    }

    #[test]
    fn free_name_skips_case_insensitive_collision() {
        let taken = |c: &str| c.eq_ignore_ascii_case("foo.note.md");
        assert_eq!(free_name("Foo", ".note.md", taken), "Foo 2.note.md");
    }

    #[test]
    fn free_name_counts_up_past_taken_names() {
        let taken = |c: &str| {
            ["foo.note.md", "foo 2.note.md"]
                .iter()
                .any(|t| c.eq_ignore_ascii_case(t))
        };
        assert_eq!(free_name("Foo", ".note.md", taken), "Foo 3.note.md");
    }
}
