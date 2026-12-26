//! File operations inside the workspace folder, confined to its root even through links.
//!
//! Limits, as in the desktop app: checking that a path stays inside the root and acting on
//! it are two steps, so another process swapping in a link between them can still escape;
//! and a file name near the filesystem's length limit cannot get a temp sibling. Temp files a
//! crash leaves behind are hidden from listings and swept once stale.

use std::collections::{HashSet, VecDeque};
use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

use crate::checked_write::{PREV_SUFFIX, move_file_without_replace};

use wf_core::workspace::{UnsafePath, safe_workspace_path};

/// Marks a write in progress; listings skip these so a crash mid-write shows no ghost file.
pub const TEMP_SUFFIX: &str = ".wftmp";

/// How many folders below the walked one [`Vault::walk`] descends; deeper files are left out.
pub const WALK_DEPTH_MAX: usize = 64;

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Whether a listed entry is a file or a folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryKind {
    /// A regular file (links are followed, so a link to a file is a file).
    File,
    /// A folder.
    Dir,
}

/// One file or folder inside the workspace.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Normalized path relative to the workspace root, `/`-separated.
    pub path: String,
    /// Size in bytes.
    pub size: u64,
    /// Last modification time.
    pub modified: SystemTime,
    /// File or folder.
    pub kind: EntryKind,
}

/// Why a vault operation failed.
#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    /// The path itself is refused by `safe_workspace_path`.
    #[error("Unsafe workspace path: {0}")]
    UnsafePath(String),
    /// The path is inside the root by name but resolves outside it through a link.
    /// Shows the relative path, not the absolute one the desktop app shows, so the
    /// message never reveals where the workspace lives on disk.
    #[error("Path escapes the workspace folder: {0}")]
    Escape(String),
    /// The file holds more than `max` bytes; only `max + 1` were read.
    #[error("{path} is over {max} bytes")]
    TooLarge {
        /// The relative path that was read.
        path: String,
        /// The cap it went over.
        max: u64,
    },
    /// The filesystem refused the operation.
    #[error("{op} {path}: {source}")]
    Io {
        /// The operation that failed, e.g. `write`.
        op: &'static str,
        /// The relative path it was run on.
        path: String,
        /// The underlying error.
        #[source]
        source: io::Error,
    },
}

impl From<UnsafePath> for VaultError {
    fn from(err: UnsafePath) -> Self {
        Self::UnsafePath(err.0)
    }
}

impl VaultError {
    /// The OS error kind for an [`VaultError::Io`]; `None` for refusals.
    #[must_use]
    pub fn io_kind(&self) -> Option<io::ErrorKind> {
        match self {
            Self::Io { source, .. } => Some(source.kind()),
            Self::UnsafePath(_) | Self::Escape(_) | Self::TooLarge { .. } => None,
        }
    }
}

/// A workspace folder on disk; every path is checked before it is touched.
pub struct Vault {
    root: PathBuf,
    real_root: OnceLock<PathBuf>,
}

impl Vault {
    /// A vault rooted at `root`. Nothing is touched until an operation runs.
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            real_root: OnceLock::new(),
        }
    }

    fn real_root(&self) -> Result<&Path, VaultError> {
        if let Some(real) = self.real_root.get() {
            return Ok(real);
        }
        let real = fs::canonicalize(&self.root).map_err(|source| {
            io_err(
                "open workspace folder",
                &self.root.to_string_lossy(),
                source,
            )
        })?;
        Ok(self.real_root.get_or_init(|| real))
    }

    /// The folder this vault is confined to.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The raw bytes of a file.
    ///
    /// # Errors
    /// Refused paths, escapes through links, or any read failure.
    pub fn read_file(&self, rel: &str) -> Result<Vec<u8>, VaultError> {
        let target = self.resolve(rel)?;
        fs::read(&target).map_err(|source| io_err("read", rel, source))
    }

    /// The raw bytes of a file, refusing one over `max` bytes; reads at most `max + 1` bytes,
    /// so a file that grows while it is read cannot exhaust memory.
    ///
    /// # Errors
    /// Same as [`Vault::read_file`], plus [`VaultError::TooLarge`].
    pub fn read_file_max(&self, rel: &str, max: u64) -> Result<Vec<u8>, VaultError> {
        let target = self.resolve(rel)?;
        let file = fs::File::open(&target).map_err(|source| io_err("read", rel, source))?;
        let cap = file
            .metadata()
            .ok()
            .and_then(|meta| usize::try_from(meta.len().min(max)).ok())
            .unwrap_or(0);
        let mut buf = Vec::with_capacity(cap);
        let _read = file
            .take(max.saturating_add(1))
            .read_to_end(&mut buf)
            .map_err(|source| io_err("read", rel, source))?;
        let too_large = u64::try_from(buf.len()).map_or(true, |len| len > max);
        if too_large {
            return Err(VaultError::TooLarge {
                path: rel.to_owned(),
                max,
            });
        }
        Ok(buf)
    }

    /// A file decoded as UTF-8 without a leading byte order mark, with invalid bytes
    /// replaced (matches `TextDecoder`).
    ///
    /// # Errors
    /// Same as [`Vault::read_file`].
    pub fn read_text(&self, rel: &str) -> Result<String, VaultError> {
        let bytes = self.read_file(rel)?;
        Ok(decode_text(bytes))
    }

    /// [`Vault::read_text`] for a file refusing one over `max` bytes; the byte order mark counts.
    ///
    /// # Errors
    /// Same as [`Vault::read_file_max`].
    pub fn read_text_max(&self, rel: &str, max: u64) -> Result<String, VaultError> {
        let bytes = self.read_file_max(rel, max)?;
        Ok(decode_text(bytes))
    }

    /// Replace a file's bytes, creating parent folders; never leaves a torn file behind.
    ///
    /// This is the checked write with no expected digest (law V9 in
    /// `docs/building/core/laws.md`): the bytes on disk when it starts count as seen, and a
    /// change another process makes before the swap is kept as a conflict copy.
    ///
    /// # Errors
    /// Refused paths, escapes, or any write or rename failure (the temp file is removed).
    pub fn write_file(&self, rel: &str, data: &[u8]) -> Result<(), VaultError> {
        self.write_file_with_hook(rel, data, &mut || {})
    }

    /// Remove a file, or a folder when `recursive`; a missing path is not an error.
    /// A link to a folder is removed as a link; its target is left alone.
    ///
    /// This is a plain unlink for temp files, internal state, caches and rename sources. A
    /// delete the user asked for goes through [`Vault::delete_to_trash`] (law V8).
    ///
    /// # Errors
    /// Refused paths, escapes, a non-empty folder without `recursive`, or any removal failure.
    pub fn remove(&self, rel: &str, recursive: bool) -> Result<(), VaultError> {
        let target = self.resolve(rel)?;
        let meta = match fs::symlink_metadata(&target) {
            Ok(meta) => meta,
            Err(source) if source.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(source) => return Err(io_err("remove", rel, source)),
        };
        let outcome = if is_dir_link(&meta) {
            fs::remove_dir(&target)
        } else if !meta.is_dir() {
            fs::remove_file(&target)
        } else if recursive {
            fs::remove_dir_all(&target)
        } else {
            // Without `recursive` only an empty folder goes; a non-empty one is refused, never emptied.
            fs::remove_dir(&target).or_else(|err| {
                // Windows refuses a read-only folder; the flag means nothing to Explorer on a folder.
                if err.kind() != io::ErrorKind::PermissionDenied || !meta.permissions().readonly() {
                    return Err(err);
                }
                let mut perms = meta.permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                fs::set_permissions(&target, perms)?;
                fs::remove_dir(&target)
            })
        };
        outcome.map_err(|source| io_err("remove", rel, source))
    }

    /// Create a folder and any missing parents; an existing folder is fine.
    ///
    /// # Errors
    /// Refused paths, escapes, or a creation failure.
    pub fn mkdirp(&self, rel: &str) -> Result<(), VaultError> {
        let target = self.resolve(rel)?;
        fs::create_dir_all(&target).map_err(|source| io_err("create folder", rel, source))
    }

    /// The direct children of a folder, sorted by path; a missing folder lists as empty.
    ///
    /// Temp files and children that vanish or escape are left out.
    ///
    /// # Errors
    /// Refused paths, escapes, or a folder that exists but cannot be read.
    pub fn list(&self, dir: &str) -> Result<Vec<Entry>, VaultError> {
        let (at, target) = self.folder(dir)?;
        let reader = match fs::read_dir(&target) {
            Ok(reader) => reader,
            Err(source) if source.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(source) => return Err(io_err("list", &at, source)),
        };
        let mut out = Vec::new();
        for child in reader {
            let child = child.map_err(|source| io_err("list", &at, source))?;
            let Ok(name) = child.file_name().into_string() else {
                continue;
            };
            // Generated temps and `.wfprev` leftovers of a crashed or settled write are not files.
            if is_generated_temp(&name) || name.ends_with(PREV_SUFFIX) {
                continue;
            }
            let rel = if at.is_empty() {
                name
            } else {
                format!("{at}/{name}")
            };
            // Inside an already-verified folder, non-symlink entries cannot escape via a link;
            // read metadata directly instead of re-canonicalizing root + target per child.
            let direct = match child.file_type() {
                Ok(ft) if !ft.is_symlink() => safe_workspace_path(&rel).ok().and_then(|safe| {
                    let meta = child.metadata().ok()?;
                    let modified = meta.modified().ok()?;
                    Some(Entry {
                        path: safe,
                        size: meta.len(),
                        modified,
                        kind: if meta.is_dir() {
                            EntryKind::Dir
                        } else {
                            EntryKind::File
                        },
                    })
                }),
                _ => None,
            };
            if let Some(entry) = direct.or_else(|| self.stat(&rel)) {
                out.push(entry);
            }
        }
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    /// Every file under a folder; subfolders that cannot be read are skipped.
    ///
    /// Files reached without links come first, depth-first in list order; links to folders
    /// are followed afterwards, in the order they were met. Each real folder is entered once,
    /// so a file is listed under its real path when it has one, a link back up the tree
    /// cannot loop, and a folder reached only through a link is listed under the link's
    /// name. Folders more than [`WALK_DEPTH_MAX`] levels below `dir` are not entered.
    ///
    /// # Errors
    /// Only when the top folder itself cannot be listed.
    pub fn walk(&self, dir: &str) -> Result<Vec<Entry>, VaultError> {
        let entries = self.list(dir)?;
        let (_, top) = self.folder(dir)?;
        let mut seen = HashSet::new();
        if let Ok(real) = fs::canonicalize(&top) {
            let _ = seen.insert(real);
        }
        let mut links = VecDeque::new();
        let mut out = Vec::new();
        for entry in entries {
            self.collect(entry, 1, &mut seen, &mut links, &mut out);
        }
        while let Some((link, depth)) = links.pop_front() {
            self.enter(&link, depth, &mut seen, &mut links, &mut out);
        }
        Ok(out)
    }

    /// Metadata for one path, following links; any failure (refused, escaped, missing) is `None`.
    #[must_use]
    pub fn stat(&self, rel: &str) -> Option<Entry> {
        let safe = safe_workspace_path(rel).ok()?;
        let target = self.resolve(&safe).ok()?;
        let meta = fs::metadata(&target).ok()?;
        Some(Entry {
            path: safe,
            size: meta.len(),
            modified: meta.modified().ok()?,
            kind: if meta.is_dir() {
                EntryKind::Dir
            } else {
                EntryKind::File
            },
        })
    }

    /// Move a file to a new path, creating its parent folders. An existing file at `to` is
    /// never replaced: the move is refused. A case-only rename of the file itself is allowed.
    ///
    /// # Errors
    /// Refused or escaping paths (checked `to` first, then `from`), a `to` that already exists
    /// (`AlreadyExists`), or the rename failing.
    pub fn rename(&self, from: &str, to: &str) -> Result<(), VaultError> {
        let dest = self.resolve(to)?;
        let src = self.resolve(from)?;
        let clash = fs::symlink_metadata(&dest).is_ok()
            && fs::canonicalize(&dest).ok() != fs::canonicalize(&src).ok();
        if clash {
            return Err(io_err(
                "rename",
                to,
                io::Error::new(io::ErrorKind::AlreadyExists, "the target already exists"),
            ));
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|source| io_err("create folder", to, source))?;
        }
        let is_regular_file = fs::symlink_metadata(&src)
            .ok()
            .is_some_and(|meta| meta.file_type().is_file());
        if is_regular_file {
            move_file_without_replace(&src, &dest).map_err(|source| {
                let side = if source.kind() == io::ErrorKind::AlreadyExists {
                    to
                } else {
                    from
                };
                io_err("rename", side, source)
            })
        } else {
            fs::rename(&src, &dest).map_err(|source| io_err("rename", from, source))
        }
    }

    /// Move a file in one step, creating its parent folders and replacing a file at `to`.
    /// This is the workspace port's rename, which callers use to finish an atomic write.
    ///
    /// # Errors
    /// Refused or escaping paths, a missing source, a folder source, or the rename failing.
    pub fn rename_replacing(&self, from: &str, to: &str) -> Result<(), VaultError> {
        let dest = self.resolve(to)?;
        let src = self.resolve(from)?;
        // Files only: a folder rename could replace an empty folder at `to` (Unix).
        let meta = fs::symlink_metadata(&src).map_err(|source| io_err("rename", from, source))?;
        if meta.is_dir() {
            return Err(io_err(
                "rename",
                from,
                io::Error::new(io::ErrorKind::IsADirectory, "a folder is not moved here"),
            ));
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|source| io_err("create folder", to, source))?;
        }
        fs::rename(&src, &dest).map_err(|source| io_err("rename", from, source))
    }

    /// Normalized relative folder and its absolute target; `""` and `"."` are the root.
    fn folder(&self, dir: &str) -> Result<(String, PathBuf), VaultError> {
        if dir.is_empty() || dir == "." {
            return Ok((String::new(), self.root.clone()));
        }
        let safe = safe_workspace_path(dir)?;
        let target = self.resolve(&safe)?;
        Ok((safe, target))
    }

    /// Append `entry` if it is a file, queue it in `links` if it is a link to a folder, or
    /// else walk the folder `depth` levels down.
    fn collect(
        &self,
        entry: Entry,
        depth: usize,
        seen: &mut HashSet<PathBuf>,
        links: &mut VecDeque<(Entry, usize)>,
        out: &mut Vec<Entry>,
    ) {
        if entry.kind == EntryKind::File {
            out.push(entry);
            return;
        }
        let joined = entry
            .path
            .split('/')
            .fold(self.root.clone(), |acc, segment| acc.join(segment));
        let is_link = fs::symlink_metadata(&joined)
            .ok()
            .is_some_and(|meta| meta.file_type().is_symlink());
        if is_link {
            links.push_back((entry, depth));
            return;
        }
        self.enter(&entry, depth, seen, links, out);
    }

    /// Collect every child of the folder `entry`, `depth` levels down, when that is within
    /// [`WALK_DEPTH_MAX`] and its real path is not in `seen` yet.
    fn enter(
        &self,
        entry: &Entry,
        depth: usize,
        seen: &mut HashSet<PathBuf>,
        links: &mut VecDeque<(Entry, usize)>,
        out: &mut Vec<Entry>,
    ) {
        if depth > WALK_DEPTH_MAX {
            return;
        }
        let real = self
            .resolve(&entry.path)
            .ok()
            .and_then(|p| fs::canonicalize(p).ok());
        if !real.is_some_and(|real| seen.insert(real)) {
            return;
        }
        let Ok(children) = self.list(&entry.path) else {
            return;
        };
        for child in children {
            self.collect(child, depth + 1, seen, links, out);
        }
    }

    /// Map a relative path to an absolute one inside the root, or refuse it.
    pub(crate) fn resolve(&self, rel: &str) -> Result<PathBuf, VaultError> {
        let safe = safe_workspace_path(rel)?;
        let target = safe
            .split('/')
            .fold(self.root.clone(), |acc, segment| acc.join(segment));
        let real_root = self.real_root()?;
        assert_inside(real_root, &target, rel)?;
        Ok(target)
    }
}

/// UTF-8 text without a leading byte order mark; invalid bytes become U+FFFD.
fn decode_text(bytes: Vec<u8>) -> String {
    if bytes.starts_with(b"\xEF\xBB\xBF") {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(err) => String::from_utf8_lossy(err.as_bytes()).into_owned(),
    }
}

pub(crate) fn io_err(op: &'static str, path: &str, source: io::Error) -> VaultError {
    VaultError::Io {
        op,
        path: path.to_owned(),
        source,
    }
}

/// Whether `meta` (from `symlink_metadata`) is a Windows folder link or junction, which
/// `remove_file` cannot delete; elsewhere a link to a folder is removed like a file.
#[cfg(windows)]
fn is_dir_link(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::FileTypeExt;
    meta.file_type().is_symlink_dir()
}

/// Whether `meta` is a folder link `remove_file` cannot delete: never, off Windows.
#[cfg(not(windows))]
fn is_dir_link(_meta: &fs::Metadata) -> bool {
    false
}

/// Whether `name` is a temp file this crate generated: `<name>.<pid>.<seq>.wftmp` (see
/// [`temp_beside`]). A user's own file that merely ends in `.wftmp` is not one of these.
pub(crate) fn is_generated_temp(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(TEMP_SUFFIX) else {
        return false;
    };
    let Some((rest, seq)) = stem.rsplit_once('.') else {
        return false;
    };
    let Some((original, pid)) = rest.rsplit_once('.') else {
        return false;
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    !original.is_empty() && digits(pid) && digits(seq)
}

/// A unique sibling of `target` named `<file name>.<pid>.<seq>.wftmp`.
pub(crate) fn temp_beside(target: &Path) -> PathBuf {
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut name: OsString = target
        .file_name()
        .map(ToOwned::to_owned)
        .unwrap_or_default();
    name.push(format!(".{}.{seq}{TEMP_SUFFIX}", std::process::id()));
    target.with_file_name(name)
}

/// The deepest ancestor of `target` that exists (canonicalized), with the missing tail below it.
fn nearest_existing(target: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut tail = PathBuf::new();
    let mut cursor = target;
    loop {
        if let Ok(real) = fs::canonicalize(cursor) {
            return Some((real, tail));
        }
        tail = Path::new(cursor.file_name()?).join(&tail);
        cursor = cursor.parent()?;
    }
}

/// `..` and absolute paths are already refused, so the only way out left is a link planted
/// inside the folder. A write `mkdir -p`s the rest, which follows a linked ancestor, so the
/// nearest existing ancestor is what gets checked.
fn assert_inside(real_root: &Path, target: &Path, shown: &str) -> Result<(), VaultError> {
    let Some((existing, tail)) = nearest_existing(target) else {
        return Err(VaultError::Escape(shown.to_owned()));
    };
    if existing.join(tail).strip_prefix(real_root).is_err() {
        return Err(VaultError::Escape(shown.to_owned()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assert_inside_fails_closed_when_no_ancestor_exists() {
        let missing = Path::new("nonexistent-wf-ancestor-dir/note.md");
        assert!(nearest_existing(missing).is_none());
        assert!(matches!(
            assert_inside(Path::new("/vault"), missing, "note.md"),
            Err(VaultError::Escape(path)) if path == "note.md"
        ));
    }
}
