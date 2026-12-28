//! Per-device base store: the last synced text of each item, as files under
//! `.weaveforge/local/bases/`.
//!
//! Local only and never synced, so each device keeps its own bases.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use wf_core::sync::frontmatter::{bytes_digest, canonical_text};

use crate::checked_write::{sync_parent, write_temp};
use crate::now_ms;
use crate::vault::temp_beside;

/// Why a base store operation failed.
#[derive(Debug, thiserror::Error)]
pub enum BaseError {
    /// A base file or the `.weaveforge/local/bases/` folder could not be read or written.
    #[error("Base store folder error: {0}")]
    Io(#[from] io::Error),
    /// A base's `.json` file could not be parsed or written.
    #[error("Base store file error: {0}")]
    Json(#[from] serde_json::Error),
}

/// One stored base.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    /// Canonical text (LF line endings).
    pub text: String,
    /// Hex SHA-256 of the canonical text.
    pub digest: String,
    /// Encoded Yjs state, when the item had one.
    pub yjs_state: Option<Vec<u8>>,
    /// When the base was last written, in Unix milliseconds.
    pub updated_at: i64,
}

/// The per-device folder of bases, one `<stem>.json` (+ optional `<stem>.yjs`) per item.
pub struct BaseStore {
    dir: PathBuf,
}

impl BaseStore {
    /// Open (creating if needed) the base store of the workspace at `workspace_root`.
    pub fn open(workspace_root: &Path) -> Result<Self, BaseError> {
        let dir = workspace_root
            .join(".weaveforge")
            .join("local")
            .join("bases");
        fs::create_dir_all(&dir)?;
        Ok(Self { dir })
    }

    fn paths(&self, item_id: &str) -> (PathBuf, PathBuf) {
        let key = stem(item_id);
        (
            self.dir.join(format!("{key}.json")),
            self.dir.join(format!("{key}.yjs")),
        )
    }

    /// The stored base of `item_id`, if any.
    pub fn get(&self, item_id: &str) -> Result<Option<Base>, BaseError> {
        let (json_path, yjs_path) = self.paths(item_id);
        let bytes = match fs::read(&json_path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let json: serde_json::Value = serde_json::from_slice(&bytes)?;
        let yjs_state = match fs::read(&yjs_path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        Ok(Some(Base {
            text: json_str(&json, "text")?,
            digest: json_str(&json, "digest")?,
            yjs_state,
            updated_at: json["updated_at"]
                .as_i64()
                .ok_or_else(|| invalid("updated_at"))?,
        }))
    }

    /// Store `text` (canonicalised) as the base of `item_id`; returns its digest. A `None`
    /// `yjs_state` keeps the stored state only while the text digest is unchanged; once the
    /// text changes (or the existing `.json` is corrupt), the state given (or none) replaces
    /// it, so a stale state is never kept.
    pub fn set(
        &self,
        item_id: &str,
        text: &str,
        yjs_state: Option<&[u8]>,
    ) -> Result<String, BaseError> {
        let (json_path, yjs_path) = self.paths(item_id);
        let canonical = canonical_text(text);
        let digest = bytes_digest(canonical.as_bytes());
        // Yjs first, so a crash never leaves a json that points at a missing state.
        match yjs_state {
            Some(bytes) => write_atomic(&yjs_path, bytes)?,
            None => {
                // Read only the `.json` digest (never `.yjs`); corrupt JSON recovers as changed.
                let unchanged = stored_digest(&json_path)?.is_some_and(|prev| prev == digest);
                if !unchanged {
                    let _ = remove_if_exists(&yjs_path)?;
                }
            }
        }
        let json = serde_json::json!({
            "text": canonical,
            "digest": digest,
            "updated_at": now_ms(),
        });
        write_atomic(&json_path, serde_json::to_string(&json)?.as_bytes())?;
        Ok(digest)
    }

    /// Drop the base of `item_id`; true when one was there.
    pub fn remove(&self, item_id: &str) -> Result<bool, BaseError> {
        let (json_path, yjs_path) = self.paths(item_id);
        let existed = remove_if_exists(&json_path)?;
        let _ = remove_if_exists(&yjs_path)?;
        Ok(existed)
    }
}

/// Reads only the `"digest"` field from an existing `.json` base file.
/// Missing or corrupt JSON returns `Ok(None)` so `BaseStore::set` can overwrite and recover.
fn stored_digest(json_path: &Path) -> io::Result<Option<String>> {
    let bytes = match fs::read(json_path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return Ok(None);
    };
    Ok(json["digest"].as_str().map(str::to_owned))
}

/// File stem for an item: lowercase hex SHA-256 of its id.
fn stem(item_id: &str) -> String {
    Sha256::digest(item_id.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Write `bytes` to a `<name>.<pid>.<seq>.wftmp` beside `path`, synced, then rename it over
/// `path` and sync the folder. The name is unique per write and matches `Vault::sweep_stale_temps`.
fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = temp_beside(path);
    write_temp(&tmp, bytes)
        .and_then(|()| fs::rename(&tmp, path))
        .inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })?;
    sync_parent(path);
    Ok(())
}

/// Delete `path`; true when it existed.
fn remove_if_exists(path: &Path) -> io::Result<bool> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn json_str(json: &serde_json::Value, key: &str) -> Result<String, BaseError> {
    json[key]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| invalid(key))
}

fn invalid(key: &str) -> BaseError {
    BaseError::Io(io::Error::new(
        io::ErrorKind::InvalidData,
        format!("base file is missing `{key}`"),
    ))
}
