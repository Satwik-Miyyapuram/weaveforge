//! Vault file commands for the page: read, write, list, stat and remove inside the chosen folder.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

use tauri::Manager as _;

use crate::commands::ShellError;
use crate::prefs::Prefs;
use crate::vault::{NO_ROOT, VaultEntry, VaultRoot, VaultSession, VaultState};
use crate::vault_choice::{
    Choice, adopt_choice, default_workspace_folder, forget_choice, missing_remembered,
    retry_remembered, setup_needed,
};
use crate::vault_watcher::WatchSlot;

/// Said when the bytes from the page are not valid base64; nothing is written.
pub const BAD_BYTES: &str = "Those bytes could not be read.";
/// Said when the Skip folder cannot be created.
pub const NOT_CREATED: &str = "WeaveForge could not create that folder.";
/// Said when a folder dialog is already open; the second pick is refused, not read as a cancel.
pub const PICK_BUSY: &str = "A folder dialog is already open. Finish or close it first.";
/// Said when the blocking task that ran a file operation panicked.
pub const TASK_FAILED: &str = "The folder could not be read.";
/// Said when the workspace folder changes mid-call between `read_many` batches.
pub const ROOT_CHANGED: &str = "The workspace folder changed while reading files.";
/// Most files read under one `VaultState` read lock in `read_many`, so huge batches yield to writers.
pub const READ_MANY_BATCH: usize = 64;
/// Header carrying the percent-encoded workspace-relative path for binary `vault_write_bytes` IPC.
pub const IPC_PATH_HEADER: &str = "x-wf-path";

/// Refuses a text write that would put a secret in a synced config file, so the vault
/// commands cannot bypass the guard.
fn check_text_write(path: &str, contents: &str) -> Result<(), String> {
    wf_core::settings::secret_guard::check_config_write(path, contents).map_err(|e| e.to_string())
}

/// The same refusal for bytes.
fn check_bytes_write(path: &str, bytes: &[u8]) -> Result<(), String> {
    wf_core::settings::secret_guard::check_config_bytes(path, bytes).map_err(|e| e.to_string())
}

/// Runs `job` on the session in a blocking task, because file IO must not hold the async runtime.
async fn blocking<T, F>(state: &VaultState, job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&VaultSession) -> Result<T, String> + Send + 'static,
{
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let session = state.lock();
        job(&session)
    })
    .await
    .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
}

/// `blocking` for a job that only reads, so reads run side by side.
async fn blocking_read<T, F>(state: &VaultState, job: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&VaultSession) -> Result<T, String> + Send + 'static,
{
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let session = state.read();
        job(&session)
    })
    .await
    .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
}

/// The chosen workspace folder, or `None` when none is chosen.
pub async fn root(state: &VaultState) -> Option<VaultRoot> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let session = state.read();
        session.root()
    })
    .await
    .ok()
    .flatten()
}

/// Text of a file in the chosen folder; `None` when the file is missing.
///
/// # Errors
/// No folder chosen, a refused path, or a file over the size cap.
pub async fn read(state: &VaultState, path: String) -> Result<Option<String>, String> {
    blocking_read(state, move |session| session.read_text(&path)).await
}

/// One file's result in `read_many`: its text, nothing when missing, or why it could not be read.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
pub struct ReadEntry {
    /// The text; `None` when the file is missing or could not be read.
    pub text: Option<String>,
    /// Why this one file could not be read (a refused path, over the size cap).
    pub error: Option<String>,
}

/// Texts of many files in one call, in order, so loading a folder costs one round trip instead of one per file.
/// Reads in bounded batches of `READ_MANY_BATCH` so large batches yield the vault read lock to writers.
/// Fails if the workspace folder changes between batches so results are never mixed across vaults.
///
/// # Errors
/// No folder chosen, or the folder changed mid-call; a bad single file is reported in its own entry.
pub async fn read_many(state: &VaultState, paths: Vec<String>) -> Result<Vec<ReadEntry>, String> {
    if paths.is_empty() {
        return blocking_read(state, |session| {
            if session.root().is_none() {
                return Err(NO_ROOT.to_owned());
            }
            Ok(Vec::new())
        })
        .await;
    }
    let mut entries = Vec::with_capacity(paths.len());
    let mut expected_root: Option<String> = None;
    let mut iter = paths.into_iter();
    loop {
        let chunk: Vec<String> = iter.by_ref().take(READ_MANY_BATCH).collect();
        if chunk.is_empty() {
            break;
        }
        let initial_root = expected_root.clone();
        let (batch_root, batch) = blocking_read(state, move |session| {
            let current_root = session.root().ok_or_else(|| NO_ROOT.to_owned())?.path;
            if let Some(ref initial) = initial_root
                && current_root != *initial
            {
                return Err(ROOT_CHANGED.to_owned());
            }
            let batch = chunk
                .iter()
                .map(|path| match session.read_text(path) {
                    Ok(text) => ReadEntry { text, error: None },
                    Err(error) => ReadEntry {
                        text: None,
                        error: Some(error),
                    },
                })
                .collect::<Vec<_>>();
            Ok((current_root, batch))
        })
        .await?;
        if expected_root.is_none() {
            expected_root = Some(batch_root);
        }
        entries.extend(batch);
    }
    Ok(entries)
}

/// Writes text to a file in the chosen folder, creating its folders.
///
/// # Errors
/// No folder chosen, a refused path, a secret in a config file, or contents over the size cap.
pub async fn write(state: &VaultState, path: String, contents: String) -> Result<(), String> {
    blocking(state, move |session| {
        check_text_write(&path, &contents)?;
        session.write_text(&path, &contents)
    })
    .await
}

/// Raw bytes of a file in the chosen folder; `None` when the file is missing.
///
/// # Errors
/// No folder chosen, a refused path, or a file over the size cap.
pub async fn read_raw(state: &VaultState, path: String) -> Result<Option<Vec<u8>>, String> {
    blocking_read(state, move |session| session.read_bytes(&path)).await
}

/// Decodes a percent-encoded path carried in `IPC_PATH_HEADER` for binary IPC.
///
/// # Errors
/// `BAD_ARGUMENT` when the header is missing, empty, or contains invalid percent-encoding/UTF-8.
pub fn decode_ipc_path(raw: &str) -> Result<String, String> {
    crate::protocol::percent_decode(raw)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| crate::vault::BAD_ARGUMENT.to_owned())
}

/// Bytes of a file in the chosen folder as standard base64; `None` when the file is missing.
///
/// # Errors
/// No folder chosen, a refused path, or a file over the size cap.
pub async fn read_bytes(state: &VaultState, path: String) -> Result<Option<String>, String> {
    Ok(read_raw(state, path)
        .await?
        .map(|bytes| STANDARD.encode(bytes)))
}

/// Writes bytes, given as standard base64, to a file in the chosen folder.
///
/// # Errors
/// Invalid base64 (nothing is written), no folder chosen, a refused path, or contents over the size cap.
pub async fn write_bytes(state: &VaultState, path: String, bytes: String) -> Result<(), String> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let raw = decode_bytes(&bytes)?;
        let session = state.lock();
        check_bytes_write(&path, &raw)?;
        session.write_bytes(&path, &raw)
    })
    .await
    .map_err(|_| TASK_FAILED.to_owned())?
}

/// Decodes standard base64 bytes from the page.
///
/// # Errors
/// `BAD_BYTES` when `bytes` is not valid base64.
pub fn decode_bytes(bytes: &str) -> Result<Vec<u8>, String> {
    STANDARD.decode(bytes).map_err(|_| BAD_BYTES.to_owned())
}

/// Writes raw bytes to a file in the chosen folder.
///
/// # Errors
/// No folder chosen, a refused path, a secret in a config file, or contents over the size cap.
pub async fn write_raw(state: &VaultState, path: String, bytes: Vec<u8>) -> Result<(), String> {
    blocking(state, move |session| {
        check_bytes_write(&path, &bytes)?;
        session.write_bytes(&path, &bytes)
    })
    .await
}

/// Entries directly inside `path`, or inside the chosen folder when `path` is `None`.
///
/// # Errors
/// No folder chosen, a refused path, or a folder that cannot be read.
pub async fn list(state: &VaultState, path: Option<String>) -> Result<Vec<VaultEntry>, String> {
    blocking_read(state, move |session| session.list(path.as_deref())).await
}

/// Metadata for one file or folder; `None` when it is missing.
///
/// # Errors
/// No folder chosen.
pub async fn stat(state: &VaultState, path: String) -> Result<Option<VaultEntry>, String> {
    blocking_read(state, move |session| session.stat(&path)).await
}

/// Removes one file; a missing file is not an error. Folders are never removed.
///
/// # Errors
/// No folder chosen, a refused path, or a folder.
pub async fn remove(state: &VaultState, path: String) -> Result<(), String> {
    blocking(state, move |session| session.remove(&path)).await
}

/// The chosen workspace folder, or nothing when none is chosen.
///
/// # Errors
/// Never; the answer is always `Ok`.
#[tauri::command]
#[specta::specta]
pub async fn vault_root(
    state: tauri::State<'_, VaultState>,
) -> Result<Option<VaultRoot>, ShellError> {
    Ok(root(state.inner()).await)
}

/// Asks the reader for a workspace folder in a native dialog and moves the workspace there.
///
/// Cancelling answers the current folder unchanged. The page never names a folder.
///
/// # Errors
/// The reason the picked folder cannot hold a workspace; nothing changes.
#[tauri::command]
#[specta::specta]
pub async fn vault_choose(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    vault: tauri::State<'_, VaultState>,
    prefs: tauri::State<'_, Prefs>,
    watch: tauri::State<'_, WatchSlot>,
) -> Result<Choice, ShellError> {
    // The dialog is modal; this also refuses a second pick that slips in while one is open.
    let Some(_choosing) = Choosing::start() else {
        return Err(ShellError::from(PICK_BUSY.to_owned()));
    };
    let picked = choose_folder(&app, &window).await;
    let vault = vault.inner().clone();
    let prefs = prefs.inner().clone();
    let watch = watch.inner().clone();
    let sink = crate::change_sink(&app);
    let choice = tokio::task::spawn_blocking(move || {
        adopt_choice(&vault, &prefs, &watch, picked.as_deref(), sink)
    })
    .await
    .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
    .map_err(ShellError::from)?;
    log_warnings(&app, &choice);
    move_settings_secrets(&app, &choice);
    Ok(choice)
}

/// Keeps a pick's warnings in the app log as well as showing them on the page.
fn log_warnings(app: &tauri::AppHandle, choice: &Choice) {
    let path = choice.root.as_ref().map_or("", |root| root.path.as_str());
    for warning in &choice.warnings {
        crate::log_vault_warning(app, warning, path);
    }
}

/// Moves secrets an older version left in the newly opened workspace's settings to the
/// keychain, in the background.
fn move_settings_secrets(app: &tauri::AppHandle, choice: &Choice) {
    if choice.root.is_none() {
        return;
    }
    let vault = app.state::<VaultState>().inner().clone();
    let secrets = app.state::<crate::secrets::Secrets>().inner().clone();
    let _task =
        tauri::async_runtime::spawn(crate::settings_secrets::move_for_open_vault(vault, secrets));
}

/// The remembered folder while none is in use, so the page can say it is not available.
///
/// # Errors
/// Never; a `Result` for the command shape.
#[tauri::command]
#[specta::specta]
pub async fn vault_missing(
    vault: tauri::State<'_, VaultState>,
    prefs: tauri::State<'_, Prefs>,
) -> Result<Option<String>, ShellError> {
    let vault = vault.inner().clone();
    let prefs = prefs.inner().clone();
    tokio::task::spawn_blocking(move || missing_remembered(&vault, &prefs))
        .await
        .map_err(|_| ShellError::from(TASK_FAILED.to_owned()))
}

/// Tries the remembered folder again, after a drive is plugged back in.
///
/// # Errors
/// The reason the folder still cannot hold a workspace; nothing changes.
#[tauri::command]
#[specta::specta]
pub async fn vault_retry(
    app: tauri::AppHandle,
    vault: tauri::State<'_, VaultState>,
    prefs: tauri::State<'_, Prefs>,
    watch: tauri::State<'_, WatchSlot>,
) -> Result<Choice, ShellError> {
    let vault = vault.inner().clone();
    let prefs = prefs.inner().clone();
    let watch = watch.inner().clone();
    let sink = crate::change_sink(&app);
    let choice =
        tokio::task::spawn_blocking(move || retry_remembered(&vault, &prefs, &watch, sink))
            .await
            .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
            .map_err(ShellError::from)?;
    log_warnings(&app, &choice);
    move_settings_secrets(&app, &choice);
    Ok(choice)
}

/// Disconnects the workspace folder: no longer used, watched or remembered. The files stay.
///
/// # Errors
/// Only when the blocking task fails.
#[tauri::command]
#[specta::specta]
pub async fn vault_forget(
    app: tauri::AppHandle,
    vault: tauri::State<'_, VaultState>,
    prefs: tauri::State<'_, Prefs>,
    watch: tauri::State<'_, WatchSlot>,
) -> Result<Choice, ShellError> {
    let vault = vault.inner().clone();
    let prefs = prefs.inner().clone();
    let watch = watch.inner().clone();
    let choice = tokio::task::spawn_blocking(move || forget_choice(&vault, &prefs, &watch))
        .await
        .map_err(|_| ShellError::from(TASK_FAILED.to_owned()))?;
    log_warnings(&app, &choice);
    move_settings_secrets(&app, &choice);
    Ok(choice)
}

/// What the first-open question needs: whether to ask, and where Skip puts the workspace.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSetup {
    /// Ask the reader where the workspace lives.
    pub needed: bool,
    /// The folder Skip uses; `None` when the Documents folder is unknown.
    pub default_folder: Option<String>,
}

/// Said when the reader's Documents folder cannot be found, so Skip has nowhere to go.
pub const NO_DOCUMENTS: &str =
    "WeaveForge could not find your Documents folder. Pick a folder instead.";

/// Whether the first-open question is due, and the folder Skip would use.
///
/// # Errors
/// Never; a `Result` for the command shape.
#[tauri::command]
#[specta::specta]
pub async fn workspace_setup(
    app: tauri::AppHandle,
    prefs: tauri::State<'_, Prefs>,
) -> Result<WorkspaceSetup, ShellError> {
    let prefs = prefs.inner().clone();
    let needed = tokio::task::spawn_blocking(move || setup_needed(&prefs))
        .await
        .map_err(|_| ShellError::from(TASK_FAILED.to_owned()))?;
    let default_folder = app.path().document_dir().ok().map(|documents| {
        default_workspace_folder(&documents)
            .to_string_lossy()
            .into_owned()
    });
    Ok(WorkspaceSetup {
        needed,
        default_folder,
    })
}

/// Creates the folder Skip uses. The io cause is logged with the path; the reader gets `NOT_CREATED`.
///
/// # Errors
/// `NOT_CREATED` when the folder cannot be created.
pub fn create_skip_folder(target: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(target).map_err(|error| {
        eprintln!("[vault] could not create {}: {error}", target.display());
        NOT_CREATED.to_owned()
    })
}

/// Skip on the first-open question: the workspace goes into `WeaveForge` in the reader's Documents
/// folder, created if missing, through the same checks as a pick.
///
/// # Errors
/// The reason that folder cannot hold a workspace; nothing changes.
#[tauri::command]
#[specta::specta]
pub async fn workspace_skip(
    app: tauri::AppHandle,
    vault: tauri::State<'_, VaultState>,
    prefs: tauri::State<'_, Prefs>,
    watch: tauri::State<'_, WatchSlot>,
) -> Result<Choice, ShellError> {
    let documents = app
        .path()
        .document_dir()
        .map_err(|_| ShellError::from(NO_DOCUMENTS.to_owned()))?;
    let target = default_workspace_folder(&documents);
    let vault = vault.inner().clone();
    let prefs = prefs.inner().clone();
    let watch = watch.inner().clone();
    let sink = crate::change_sink(&app);
    let choice = tokio::task::spawn_blocking(move || {
        create_skip_folder(&target)
            .and_then(|()| adopt_choice(&vault, &prefs, &watch, Some(&target), sink))
    })
    .await
    .unwrap_or_else(|_| Err(TASK_FAILED.to_owned()))
    .map_err(ShellError::from)?;
    log_warnings(&app, &choice);
    move_settings_secrets(&app, &choice);
    Ok(choice)
}

/// Set while a folder dialog is open.
static CHOOSING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Holds `CHOOSING` for one pick and releases it when dropped, even on an early return.
struct Choosing;

impl Choosing {
    /// `None` when another pick is already open.
    fn start() -> Option<Self> {
        use std::sync::atomic::Ordering;
        CHOOSING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for Choosing {
    fn drop(&mut self) {
        CHOOSING.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// The folder the reader picked, or `None` when the dialog was cancelled or the pick is not a local path.
#[cfg(desktop)]
async fn choose_folder(
    app: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt as _;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Choose a folder for your workspace")
        .set_parent(window)
        .pick_folder(move |picked| {
            let _ = tx.send(picked);
        });
    rx.await
        .ok()
        .flatten()
        .and_then(|picked| picked.into_path().ok())
}

/// Phones have no folder picker: the workspace is the app's own store there (phase 4 design).
#[cfg(mobile)]
async fn choose_folder(
    _app: &tauri::AppHandle,
    _window: &tauri::WebviewWindow,
) -> Option<std::path::PathBuf> {
    None
}

/// Bridge (`pickFolder`): opens the folder dialog and returns the path, or `None` on cancel or
/// on a phone. Read-only: it never changes the workspace; `vault_choose` does that.
///
/// # Errors
/// A second dialog while one is open.
#[tauri::command]
#[specta::specta]
pub async fn pick_folder(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Option<String>, ShellError> {
    let Some(_choosing) = Choosing::start() else {
        return Err(ShellError::from(PICK_BUSY.to_owned()));
    };
    Ok(choose_folder(&app, &window)
        .await
        .map(|path| path.to_string_lossy().into_owned()))
}

/// Reads a text file in the chosen folder.
///
/// # Errors
/// No folder chosen, a refused path, or a file over the size cap.
#[tauri::command]
#[specta::specta]
pub async fn vault_read(
    state: tauri::State<'_, VaultState>,
    path: String,
) -> Result<Option<String>, ShellError> {
    read(state.inner(), path).await.map_err(ShellError::from)
}

/// Reads many text files in the chosen folder in one call.
///
/// # Errors
/// No folder chosen.
#[tauri::command]
#[specta::specta]
pub async fn vault_read_many(
    state: tauri::State<'_, VaultState>,
    paths: Vec<String>,
) -> Result<Vec<ReadEntry>, ShellError> {
    read_many(state.inner(), paths)
        .await
        .map_err(ShellError::from)
}

/// Writes a text file in the chosen folder.
///
/// # Errors
/// No folder chosen, a refused path, or contents over the size cap.
#[tauri::command]
#[specta::specta]
pub async fn vault_write(
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
    path: String,
    contents: String,
) -> Result<(), ShellError> {
    // Noted before writing, so the folder watch can never see the write first, and under the
    // session lock, so a folder move cannot slip between the note and the write.
    let watch = watch.inner().clone();
    blocking(state.inner(), move |session| {
        check_text_write(&path, &contents)?;
        watch.note_self_write(&path, contents.as_bytes());
        session
            .write_text(&path, &contents)
            .inspect_err(|_| watch.forget_self(&path))
    })
    .await
    .map_err(ShellError::from)
}

/// Writes a text file only if it still says `expected` (`None` = still
/// missing); `false` = it changed since it was read, and nothing was written.
///
/// # Errors
/// No folder chosen, a refused path, or contents over the size cap.
#[tauri::command]
#[specta::specta]
pub async fn vault_write_if(
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
    path: String,
    contents: String,
    expected: Option<String>,
) -> Result<bool, ShellError> {
    let watch = watch.inner().clone();
    blocking(state.inner(), move |session| {
        check_text_write(&path, &contents)?;
        watch.note_self_write(&path, contents.as_bytes());
        let written = session.write_text_if(&path, &contents, expected.as_deref());
        if !matches!(written, Ok(true)) {
            watch.forget_self(&path);
        }
        written
    })
    .await
    .map_err(ShellError::from)
}

/// Reads a binary file in the chosen folder over Tauri 2 binary IPC (`ArrayBuffer`, or JSON `null`
/// when the file is missing).
///
/// # Errors
/// No folder chosen, a refused path, or a file over the size cap.
#[tauri::command]
pub async fn vault_read_bytes(
    state: tauri::State<'_, VaultState>,
    path: String,
) -> Result<tauri::ipc::Response, ShellError> {
    let bytes = read_raw(state.inner(), path)
        .await
        .map_err(ShellError::from)?;
    Ok(match bytes {
        Some(raw) => tauri::ipc::Response::new(raw),
        None => tauri::ipc::Response::new(tauri::ipc::InvokeResponseBody::Json("null".to_owned())),
    })
}

/// Writes a binary file in the chosen folder over Tauri 2 binary IPC. The raw bytes travel in the
/// request body and the percent-encoded workspace-relative path travels in `IPC_PATH_HEADER`.
///
/// # Errors
/// Missing/malformed path header, non-binary body, no folder chosen, a refused path, or contents
/// over the size cap.
#[tauri::command]
pub async fn vault_write_bytes(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
) -> Result<(), ShellError> {
    let raw_path = request
        .headers()
        .get(IPC_PATH_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ShellError::from(crate::vault::BAD_ARGUMENT.to_owned()))?;
    let path = decode_ipc_path(raw_path).map_err(ShellError::from)?;
    let raw_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes,
        tauri::ipc::InvokeBody::Json(_) => return Err(ShellError::from(BAD_BYTES.to_owned())),
    };
    if !u64::try_from(raw_bytes.len()).is_ok_and(|len| len <= crate::vault::MAX_BLOB_BYTES) {
        return Err(ShellError::from(crate::vault::too_large(
            crate::vault::MAX_BLOB_BYTES,
        )));
    }
    let bytes = raw_bytes.clone();
    let watch = watch.inner().clone();
    blocking(state.inner(), move |session| {
        check_bytes_write(&path, &bytes)?;
        watch.note_self_write(&path, &bytes);
        session
            .write_bytes(&path, &bytes)
            .inspect_err(|_| watch.forget_self(&path))
    })
    .await
    .map_err(ShellError::from)
}

/// Lists a folder in the chosen folder; the root when `path` is absent.
///
/// # Errors
/// No folder chosen, a refused path, or a folder that cannot be read.
#[tauri::command]
#[specta::specta]
pub async fn vault_list(
    state: tauri::State<'_, VaultState>,
    path: Option<String>,
) -> Result<Vec<VaultEntry>, ShellError> {
    list(state.inner(), path).await.map_err(ShellError::from)
}

/// Metadata for one file or folder in the chosen folder.
///
/// # Errors
/// No folder chosen.
#[tauri::command]
#[specta::specta]
pub async fn vault_stat(
    state: tauri::State<'_, VaultState>,
    path: String,
) -> Result<Option<VaultEntry>, ShellError> {
    stat(state.inner(), path).await.map_err(ShellError::from)
}

/// Removes one file in the chosen folder.
///
/// # Errors
/// No folder chosen, a refused path, or a folder.
#[tauri::command]
#[specta::specta]
pub async fn vault_remove(
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
    path: String,
) -> Result<(), ShellError> {
    let watch = watch.inner().clone();
    blocking(state.inner(), move |session| {
        watch.note_self_remove(&path);
        session
            .remove(&path)
            .inspect_err(|_| watch.forget_self(&path))
    })
    .await
    .map_err(ShellError::from)
}

/// Moves one file in the chosen folder in one step, replacing a file at `to`.
///
/// # Errors
/// No folder chosen, a refused path, a secret moved into a config file, a missing
/// or folder source, or the rename failing.
#[tauri::command]
#[specta::specta]
pub async fn vault_rename(
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
    from: String,
    to: String,
) -> Result<(), ShellError> {
    let watch = watch.inner().clone();
    blocking(state.inner(), move |session| {
        note_move(session, &watch, &from, &to)?;
        session.rename(&from, &to).inspect_err(|_| {
            watch.forget_self(&from);
            watch.forget_self(&to);
        })
    })
    .await
    .map_err(ShellError::from)
}

/// Moves one file in the chosen folder in one step, never replacing a file at `to`.
/// Answers `false`, and moves nothing, when `to` is taken.
///
/// # Errors
/// No folder chosen, a refused path, a secret moved into a config file, a missing
/// or folder source, or the rename failing.
#[tauri::command]
#[specta::specta]
pub async fn vault_rename_new(
    state: tauri::State<'_, VaultState>,
    watch: tauri::State<'_, WatchSlot>,
    from: String,
    to: String,
) -> Result<bool, ShellError> {
    let watch = watch.inner().clone();
    blocking(state.inner(), move |session| {
        note_move(session, &watch, &from, &to)?;
        let moved = session.rename_new(&from, &to);
        if !matches!(moved, Ok(true)) {
            watch.forget_self(&from);
            watch.forget_self(&to);
        }
        moved
    })
    .await
    .map_err(ShellError::from)
}

/// Checks a move onto a config path for secrets and notes both ends as the app's own
/// change, before the move, so the watcher cannot report it as an outside edit.
fn note_move(
    session: &VaultSession,
    watch: &WatchSlot,
    from: &str,
    to: &str,
) -> Result<(), String> {
    let is_config = wf_core::settings::secret_guard::is_config_path(to);
    // Avoid reading/hashing large binary files (e.g. 80 MB PDFs) under an exclusive vault lock
    // just for self-write echo suppression; config paths are always checked.
    let bytes = if is_config {
        session.read_bytes(from)?
    } else if session
        .stat(from)
        .ok()
        .flatten()
        .is_some_and(|entry| entry.size <= crate::vault::MAX_TEXT_BYTES)
    {
        session.read_bytes(from).ok().flatten()
    } else {
        None
    };
    if let Some(bytes) = bytes.as_deref() {
        // A move onto a config path writes the moved file there: check it first.
        if is_config {
            wf_core::settings::secret_guard::check_config_bytes(to, bytes)
                .map_err(|e| e.to_string())?;
        }
        watch.note_self_write(to, bytes);
    }
    watch.note_self_remove(from);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{check_bytes_write, check_text_write};

    #[test]
    fn bytes_write_refuses_a_secret_in_a_config_file() {
        let secret = br#"{"ai":{"apiKey":"abc"}}"#;
        assert!(check_bytes_write(".weaveforge/settings.json", secret).is_err());
        assert!(check_bytes_write("papers/a.pdf", secret).is_ok());
    }

    #[test]
    fn text_write_refuses_a_secret_in_a_config_file() {
        let secret = r#"{"ai":{"apiKey":"abc"}}"#;
        assert!(check_text_write(".weaveforge/settings.json", secret).is_err());
        assert!(check_text_write(".weaveforge/settings.json", r#"{"theme":"crt"}"#).is_ok());
        assert!(check_text_write("notes/a.md", "apiKey: abc").is_ok());
    }
}
