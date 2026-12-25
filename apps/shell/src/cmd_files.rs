//! Files-first commands (0.9.4 L0): trash, the in-memory file index, rescans and file history.

use std::sync::{Arc, Mutex};

use tauri::Emitter as _;
use wf_core::index::IndexStore;
use wf_core::index::scan::apply_file;
use wf_core::sync::frontmatter::{FileKind, file_kind};
use wf_core::sync::git_policy::is_local_meta;
use wf_store::vault::{EntryKind, Vault};

use crate::commands::ShellError;
use crate::util::lock_or_recover;
use crate::vault::{MAX_TEXT_BYTES, VaultState};
use crate::vault_sync::file_log;
use crate::vault_watcher::WatchSlot;

/// How many paths one `vault-changed` batch from `watcher_rescan` carries at most.
pub const RESCAN_BATCH: usize = 500;
/// Said when the blocking task that ran a file command panicked.
pub const TASK_FAILED: &str = "The folder could not be read.";

/// Where a deleted file went.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TrashReply {
    /// Workspace path of the file under `.weaveforge/trash/`.
    pub trashed_to: String,
}

/// One commit that touched a file.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileCommit {
    /// Full commit id.
    pub sha: String,
    /// Author time, ISO 8601.
    pub at: String,
}

/// A file's history, newest first.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileHistory {
    /// The commits.
    pub commits: Vec<FileCommit>,
}

/// How many `vault-changed` batches a rescan sent.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RescanReply {
    /// Batch count.
    pub batches: u32,
}

/// The in-memory file index, built on first use. The app's own writes update it
/// in place; external changes, a rescan or a pull drop it.
#[derive(Clone, Default)]
pub struct IndexSlot(Arc<Mutex<Option<IndexStore>>>);

impl IndexSlot {
    /// Forgets the index; the next read rebuilds it from the files.
    pub fn invalidate(&self) {
        *lock_or_recover(&self.0) = None;
    }

    /// Brings a built index up to date with `paths` as they are now on disk
    /// (0.9.6 perf R1). An index not yet built stays unbuilt; its first read sees
    /// the change anyway. Disk reads happen outside the mutex.
    pub fn refresh(&self, vault: &Vault, paths: &[&str]) {
        if lock_or_recover(&self.0).is_none() {
            return;
        }
        let updates: Vec<(&str, Option<String>)> = paths
            .iter()
            .copied()
            .filter(|path| indexable(path) && !is_local_meta(path))
            .map(|path| {
                let text = vault
                    .read_file_max(path, MAX_TEXT_BYTES)
                    .ok()
                    .and_then(|bytes| String::from_utf8(bytes).ok());
                (path, text)
            })
            .collect();
        let mut slot = lock_or_recover(&self.0);
        let Some(store) = slot.as_mut() else {
            return;
        };
        for (path, text) in updates {
            apply_file(store, path, text.as_deref());
        }
    }

    /// Runs `read` on the index, building it from `vault` outside the mutex first when needed.
    pub fn with<T>(&self, vault: &Vault, read: impl FnOnce(&IndexStore) -> T) -> T {
        {
            let slot = lock_or_recover(&self.0);
            if let Some(store) = slot.as_ref() {
                return read(store);
            }
        }
        let built = build_index(vault);
        let mut slot = lock_or_recover(&self.0);
        let store = slot.get_or_insert(built);
        read(store)
    }
}

/// True for files the index reads: notes, canvases and project relation tables.
#[must_use]
pub fn indexable(path: &str) -> bool {
    matches!(file_kind(path), FileKind::Markdown | FileKind::Canvas)
        || path.ends_with("/.weaveforge/relations.json")
}

/// File types a watcher batch can change without touching the index: binaries,
/// ink strokes and per-item side files. Kept as a deny list so a path we cannot
/// place (a folder, an unknown type, an overflow mark) still drops the index.
const NOT_INDEXED_EXTENSIONS: &[&str] = &[
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "tif", "tiff",
];

/// Whether a changed path from a watcher batch may change the index (0.9.6 perf
/// R2): PDF, image and ink churn no longer forces a full rebuild.
#[must_use]
pub fn changes_index(path: &str) -> bool {
    if matches!(
        file_kind(path),
        FileKind::Ink
            | FileKind::Annotations
            | FileKind::Comments
            | FileKind::MetricsChunk
            | FileKind::AiAudit
    ) {
        return false;
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    !name
        .rsplit_once('.')
        .is_some_and(|(_, ext)| NOT_INDEXED_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

/// Reads every indexable file of the workspace into a fresh index; this device's own
/// `.weaveforge/` files and files over the text cap are skipped.
#[must_use]
pub fn build_index(vault: &Vault) -> IndexStore {
    let mut store = IndexStore::new();
    for entry in vault.walk("").unwrap_or_default() {
        if entry.kind != EntryKind::File || is_local_meta(&entry.path) || !indexable(&entry.path) {
            continue;
        }
        if let Ok(bytes) = vault.read_file_max(&entry.path, MAX_TEXT_BYTES)
            && let Ok(text) = String::from_utf8(bytes)
        {
            apply_file(&mut store, &entry.path, Some(&text));
        }
    }
    store
}

/// Runs `job` with the chosen folder's vault under a shared read lock in a blocking task.
pub(crate) async fn on_vault_read<T, F>(state: &VaultState, job: F) -> Result<T, ShellError>
where
    T: Send + 'static,
    F: FnOnce(&Vault) -> Result<T, String> + Send + 'static,
{
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let session = state.read();
        job(session.vault()?)
    })
    .await
    .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
    .map_err(ShellError::from)
}

/// Runs `job` with the chosen folder's vault in a blocking task.
pub(crate) async fn on_vault<T, F>(state: &VaultState, job: F) -> Result<T, ShellError>
where
    T: Send + 'static,
    F: FnOnce(&Vault) -> Result<T, String> + Send + 'static,
{
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let session = state.lock();
        job(session.vault()?)
    })
    .await
    .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
    .map_err(ShellError::from)
}

/// Moves a file to `.weaveforge/trash/<day>/`.
///
/// # Errors
/// No folder chosen, a refused or missing path, or a filesystem failure.
#[tauri::command]
#[specta::specta]
pub async fn file_delete(
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
    index: tauri::State<'_, IndexSlot>,
    path: String,
) -> Result<TrashReply, ShellError> {
    let (watch, index) = (watch.inner().clone(), index.inner().clone());
    on_vault(state.inner(), move |vault| {
        watch.note_self_remove(&path);
        let is_file = vault
            .stat(&path)
            .is_some_and(|entry| entry.kind == EntryKind::File);
        let trashed_to = vault
            .delete_to_trash(&path)
            .map_err(|e| e.to_string())
            .inspect_err(|_| watch.forget_self(&path))?;
        if is_file {
            index.refresh(vault, &[path.as_str()]);
        } else {
            index.invalidate();
        }
        Ok(TrashReply { trashed_to })
    })
    .await
}

/// Rebuilds the index and re-reports every file under `scope` (`workspace` or `dir:<path>`)
/// as `vault-changed` batches; used after a `vault-watch-overflow`.
///
/// # Errors
/// No folder chosen, or a refused folder.
#[tauri::command]
#[specta::specta]
pub async fn watcher_rescan(
    app: tauri::AppHandle,
    state: tauri::State<'_, VaultState>,
    index: tauri::State<'_, IndexSlot>,
    scope: String,
) -> Result<RescanReply, ShellError> {
    let index = index.inner().clone();
    let dir = scope.strip_prefix("dir:").unwrap_or("").to_owned();
    let paths = on_vault_read(state.inner(), move |vault| {
        index.invalidate();
        let entries = vault.walk(&dir).map_err(|e| e.to_string())?;
        Ok(entries
            .into_iter()
            .filter(|entry| entry.kind == EntryKind::File && !is_local_meta(&entry.path))
            .map(|entry| entry.path)
            .collect::<Vec<_>>())
    })
    .await?;
    let mut batches = 0_u32;
    for chunk in paths.chunks(RESCAN_BATCH) {
        let _ = app.emit(crate::VAULT_CHANGED_EVENT, chunk);
        batches = batches.saturating_add(1);
    }
    Ok(RescanReply { batches })
}

/// The commits that changed `path`, newest first.
///
/// # Errors
/// No folder chosen.
#[tauri::command]
#[specta::specta]
pub async fn git_file_history(
    vault: tauri::State<'_, VaultState>,
    path: String,
) -> Result<FileHistory, ShellError> {
    let commits = file_log(vault.inner(), &path, None)
        .await
        .map_err(ShellError::from)?;
    Ok(FileHistory {
        commits: commits
            .into_iter()
            .map(|commit| FileCommit {
                sha: commit.oid,
                at: commit.authored_at,
            })
            .collect(),
    })
}
