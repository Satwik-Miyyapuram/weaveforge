//! Per-device base store: the last synced text of each item, as files under
//! `.weaveforge/local/bases/`.
//!
//! Local only and never synced, so each device keeps its own bases.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use wf_core::sync::frontmatter::{canonical_digest, canonical_text};

use crate::checked_write::{sync_parent, write_temp};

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

    fn json_path(&self, item_id: &str) -> PathBuf {
        self.dir.join(format!("{}.json", stem(item_id)))
    }

    fn yjs_path(&self, item_id: &str) -> PathBuf {
        self.dir.join(format!("{}.yjs", stem(item_id)))
    }

    /// The stored base of `item_id`, if any.
    pub fn get(&self, item_id: &str) -> Result<Option<Base>, BaseError> {
        let bytes = match fs::read(self.json_path(item_id)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let json: serde_json::Value = serde_json::from_slice(&bytes)?;
        let yjs_state = match fs::read(self.yjs_path(item_id)) {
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
    /// text changes, the state given (or none) replaces it, so a stale state is never kept.
    pub fn set(
        &self,
        item_id: &str,
        text: &str,
        yjs_state: Option<&[u8]>,
    ) -> Result<String, BaseError> {
        let digest = canonical_digest(text);
        let unchanged = self.get(item_id)?.is_some_and(|base| base.digest == digest);
        // Yjs first, so a crash never leaves a json that points at a missing state.
        match yjs_state {
            Some(bytes) => write_atomic(&self.yjs_path(item_id), bytes)?,
            None if !unchanged => {
                let _ = remove_if_exists(&self.yjs_path(item_id))?;
            }
            None => {}
        }
        let json = serde_json::json!({
            "text": canonical_text(text),
            "digest": digest.clone(),
            "updated_at": now_ms(),
        });
        write_atomic(
            &self.json_path(item_id),
            serde_json::to_string(&json)?.as_bytes(),
        )?;
        Ok(digest)
    }

    /// Drop the base of `item_id`; true when one was there.
    pub fn remove(&self, item_id: &str) -> Result<bool, BaseError> {
        let existed = remove_if_exists(&self.json_path(item_id))?;
        let _ = remove_if_exists(&self.yjs_path(item_id))?;
        Ok(existed)
    }
}

/// File stem for an item: lowercase hex SHA-256 of its id.
fn stem(item_id: &str) -> String {
    Sha256::digest(item_id.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Write `bytes` to a `<name>.<pid>.<n>.tmp` beside `path`, synced, then rename it over
/// `path` and sync the folder. The name is unique per write, so two writers never share a
/// temp file.
fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(
        ".{}.{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let tmp = PathBuf::from(tmp);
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

/// Current time in Unix milliseconds; 0 if the clock is before 1970.
fn now_ms() -> i64 {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis());
    i64::try_from(ms).unwrap_or(i64::MAX)
}
