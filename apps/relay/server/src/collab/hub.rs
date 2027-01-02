//! Open shared documents ("rooms"): each holds its Yjs doc, lease and update log in memory.
//! The hub map lock is only held for a quick lookup, insert or remove, never across an await.

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

use yrs::updates::decoder::Decode;
use yrs::{Doc, ReadTxn, StateVector, Transact, Update};

use crate::collab::CollabState;
use crate::collab::lease::LeaseBook;
use crate::collab::protocol::{event_json, rejoin_json};
use crate::collab::quota::Quota;
use crate::collab::store::{DocRow, DocStatus};
use crate::collab::update_log::{LogHandle, UpdateLog, list_logs, log_path};

/// Broadcast queue length per room. Each queued frame may be a full-size message, so this
/// bounds what one room can hold; a peer that falls behind gets the whole doc instead.
const BROADCAST_CAPACITY: usize = 64;

/// Most bytes one room's broadcast queue may hold (F97-P2-2).
const BROADCAST_BYTE_CAP: usize = 128 * 1024 * 1024;

const _: () =
    assert!(BROADCAST_CAPACITY * crate::collab::ws::MAX_MESSAGE_BYTES <= BROADCAST_BYTE_CAP);

/// What a room broadcasts to its clients.
#[derive(Clone, Debug)]
pub enum Event {
    /// A y-sync frame from client `from` (others forward it; the sender skips it).
    Binary {
        /// The sending client.
        from: u64,
        /// The y-sync frame.
        bytes: Vec<u8>,
    },
    /// A text frame for every client.
    Text(String),
    /// Send this text frame, then close the socket.
    Close(String),
    /// Every client re-checks its access now (a grant was revoked).
    Recheck,
}

/// The mutable part of a room, behind the room's lock.
pub struct RoomInner {
    /// The live Yjs document.
    pub doc: Doc,
    /// The document epoch; bumped on restore.
    pub epoch: i64,
    /// The document format version.
    pub format_version: i64,
    /// `annotations`, `canvas`, `feed` or `note`.
    pub kind: String,
    /// The user who shared the document.
    pub owner: String,
    /// Open or closing.
    pub status: DocStatus,
    /// True when updates are in the log but not yet saved.
    pub dirty: bool,
    /// Bumped on every applied update, so a save can tell whether updates arrived while it ran.
    pub version: u64,
    /// Highest `version` already captured by a completed save or log compaction; `append_log_async`
    /// skips appending versions `<=` this so a late append cannot orphan bytes after a truncate.
    pub persisted_version: u64,
    /// The write-back lease.
    pub lease: LeaseBook,
    /// The update log on disk.
    pub log: UpdateLog,
    /// How many clients are connected.
    pub clients: usize,
    /// Set when a restore replaced this room: it takes no more updates (its log is the new room's).
    pub retired: bool,
    /// Set during server shutdown before the final `persist_all`: rejects new updates
    /// while still allowing the final save and log truncation to finish cleanly.
    pub shutting_down: bool,
    /// Bytes of the doc's state held outside the log (the last save), so this plus the log's
    /// length past `log_mark` bounds the doc's size without encoding it.
    pub base_len: u64,
    /// Log bytes the last saved snapshot already holds; the size cap does not count them twice.
    pub log_mark: u64,
    /// Unsaved applied update bytes tracked explicitly in memory so `MAX_DOC_BYTES` holds
    /// even if disk log appends fail.
    pub unsaved_bytes: u64,
}

/// One open shared document, shared by every client that joined it.
pub struct Room {
    /// The item the document belongs to.
    pub item_id: String,
    /// The project the item belongs to, when it has one (project grants target it).
    ///
    /// Copied from the row when the room opens and not refreshed after that. The relay sets it at
    /// seed and never changes it, so this only matters if the row's project is changed directly in
    /// the database while the room is open: a revoke on the new project then does not push a
    /// recheck to this room until it closes and reopens (update checks still read the row).
    /// Item-level grants still reach it.
    pub project_id: Option<String>,
    /// Held by one save at a time, so an older snapshot cannot land after a newer one.
    pub saving: tokio::sync::Mutex<()>,
    /// Serialises offloaded disk log I/O (append, truncate, compact) per room without
    /// blocking Tokio workers or holding `inner` across fsyncs.
    pub log_io: tokio::sync::Mutex<()>,
    /// Serialises `set_writer` database updates per room across lease transitions.
    pub writer_db: tokio::sync::Mutex<()>,
    /// Handle for running blocking log I/O via `tokio::task::spawn_blocking`.
    pub log_handle: LogHandle,
    /// The mutable state.
    pub inner: tokio::sync::Mutex<RoomInner>,
    /// Fan-out to the clients.
    pub tx: tokio::sync::broadcast::Sender<Event>,
}

impl Room {
    /// Sends `event` to every client; having no clients is fine.
    pub fn send(&self, event: Event) {
        let _ = self.tx.send(event);
    }
}

/// All open rooms, keyed by item id.
#[derive(Default)]
pub struct Hub {
    rooms: Mutex<HashMap<String, Arc<Room>>>,
    next_client: AtomicU64,
    /// Per-item async open gates so concurrent opens of one item serialise without blocking
    /// other items or Tokio worker threads.
    open_gates: Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
    /// Items whose log a restore could not empty: the next open cuts it before replay, so the
    /// old edits never land on the restored doc. Lost on restart, which needs both a failed
    /// truncate and a failed delete first.
    stale_logs: Mutex<HashSet<String>>,
    /// Per-user socket and document caps.
    quota: Arc<Quota>,
}

impl Hub {
    /// An empty hub.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// The open room for `item_id`.
    #[must_use]
    pub fn get(&self, item_id: &str) -> Option<Arc<Room>> {
        self.map().get(item_id).cloned()
    }

    /// Takes the room for `item_id` out of the hub.
    #[must_use]
    pub fn remove(&self, item_id: &str) -> Option<Arc<Room>> {
        self.map().remove(item_id)
    }

    /// Every open room.
    #[must_use]
    pub fn rooms(&self) -> Vec<Arc<Room>> {
        self.map().values().cloned().collect()
    }

    /// A fresh client id, unique for this process.
    #[must_use]
    pub fn next_client_id(&self) -> u64 {
        self.next_client.fetch_add(1, Ordering::Relaxed)
    }

    /// Sends a clone of `event` to every open room.
    pub fn broadcast_all(&self, event: &Event) {
        for room in self.rooms() {
            room.send(event.clone());
        }
    }

    /// Sends `event` to the open rooms that a grant on `target_id` covers: the item
    /// with that id, or the rooms of the project with that id.
    pub fn broadcast_affected(&self, target_id: &str, event: &Event) {
        for room in self.rooms() {
            if room.item_id == target_id || room.project_id.as_deref() == Some(target_id) {
                room.send(event.clone());
            }
        }
    }

    /// The per-user socket and document caps.
    #[must_use]
    pub fn quota(&self) -> &Arc<Quota> {
        &self.quota
    }

    /// Marks `item_id`'s log as holding edits from before a restore: the next open cuts it.
    pub fn mark_stale_log(&self, item_id: &str) {
        let _ = self.stale().insert(item_id.to_owned());
    }

    /// Whether `item_id`'s log was marked stale; clears the mark.
    #[must_use]
    pub fn take_stale_log(&self, item_id: &str) -> bool {
        self.stale().remove(item_id)
    }

    fn stale(&self) -> MutexGuard<'_, HashSet<String>> {
        self.stale_logs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// The room map, even when a panic poisoned its lock.
    fn map(&self) -> MutexGuard<'_, HashMap<String, Arc<Room>>> {
        self.rooms.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Returns the per-item async open gate, pruning expired entries lazily.
    fn open_gate_for(&self, item_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut gates = self
            .open_gates
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(existing) = gates.get(item_id).and_then(Weak::upgrade) {
            return existing;
        }
        if gates.len() > 256 {
            gates.retain(|_, weak| weak.strong_count() > 0);
        }
        let gate = Arc::new(tokio::sync::Mutex::new(()));
        let _ = gates.insert(item_id.to_owned(), Arc::downgrade(&gate));
        gate
    }

    /// Inserts `room` unless one is already open for its item; returns the one in the map.
    fn insert_if_absent(&self, room: Arc<Room>) -> Arc<Room> {
        let mut map = self.map();
        map.entry(room.item_id.clone()).or_insert(room).clone()
    }

    /// Whether `room` is still the open room for its item (not evicted or replaced).
    #[must_use]
    pub fn is_current(&self, room: &Room) -> bool {
        self.map()
            .get(&room.item_id)
            .is_some_and(|open| std::ptr::eq(&**open, room))
    }

    /// Removes the hub entry only if it is still `room` (not a newer room for the item).
    pub fn remove_if_same(&self, room: &Room) {
        let mut map = self.map();
        if map
            .get(&room.item_id)
            .is_some_and(|open| std::ptr::eq(&**open, room))
        {
            let _ = map.remove(&room.item_id);
        }
    }
}

/// Applies one v1 update to `doc`; the transaction ends before returning.
fn apply_bytes(doc: &Doc, bytes: &[u8]) -> Result<(), String> {
    let update = Update::decode_v1(bytes).map_err(|err| err.to_string())?;
    let mut txn = doc.transact_mut();
    txn.apply_update(update).map_err(|err| err.to_string())
}

/// The whole document as one v1 update.
fn encode_full(doc: &Doc) -> Vec<u8> {
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}

/// Deletes the item's log file; a missing file is fine. An id that cannot name a log file
/// never had one, so there is nothing to delete.
fn remove_log(dir: &Path, item_id: &str) -> Result<(), String> {
    let Some(path) = log_path(dir, item_id) else {
        return Ok(());
    };
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

/// Outcome of opening and replaying a document's update log on a blocking worker thread.
struct OpenedLog {
    doc: Doc,
    log: UpdateLog,
    replayed: bool,
    unsaved_bytes: u64,
}

/// Blocking half of [`open_room`]: opens the log, cuts stale edits if needed, and replays records.
fn open_and_replay_blocking(
    log_dir: &Path,
    item_id: &str,
    row_state: &[u8],
    stale: bool,
) -> Result<OpenedLog, (bool, String)> {
    let doc = Doc::new();
    if !row_state.is_empty() {
        apply_bytes(&doc, row_state).map_err(|err| (stale, err))?;
    }
    let mut log = UpdateLog::open(log_dir, item_id).map_err(|err| (stale, err.to_string()))?;
    if stale && let Err(err) = log.truncate() {
        return Err((true, err.to_string()));
    }
    let mut replayed = false;
    let mut unsaved_bytes: u64 = 0;
    log.for_each(|update| {
        apply_bytes(&doc, update).map_err(io::Error::other)?;
        replayed = true;
        unsaved_bytes =
            unsaved_bytes.saturating_add(u64::try_from(update.len()).unwrap_or(u64::MAX));
        Ok(())
    })
    .map_err(|err| (false, err.to_string()))?;
    Ok(OpenedLog {
        doc,
        log,
        replayed,
        unsaved_bytes,
    })
}

/// The open room for `row.item_id`, or a new one built from `row` and its update log.
pub async fn open_room(state: &CollabState, row: DocRow) -> Result<Arc<Room>, String> {
    let item_id = row.item_id;
    let project_id = row.project_id;
    if let Some(room) = state.hub.get(&item_id) {
        return Ok(room);
    }
    // Per-item async gate: concurrent opens of one item serialise without blocking other items
    // or holding a sync mutex on a Tokio worker while disk I/O runs.
    let gate = state.hub.open_gate_for(&item_id);
    let _gate = gate.lock().await;
    if let Some(room) = state.hub.get(&item_id) {
        return Ok(room);
    }
    let stale = state.hub.take_stale_log(&item_id);
    let base_len = u64::try_from(row.state.len()).unwrap_or(u64::MAX);
    let log_dir = state.config.log_dir.clone();
    let item_for_task = item_id.clone();
    let state_bytes = row.state;
    let opened = tokio::task::spawn_blocking(move || {
        open_and_replay_blocking(&log_dir, &item_for_task, &state_bytes, stale)
    })
    .await
    .map_err(|err| err.to_string())?
    .map_err(|(restore_stale, err)| {
        if restore_stale {
            state.hub.mark_stale_log(&item_id);
        }
        err
    })?;
    let log_handle = opened.log.handle();
    let inner = RoomInner {
        doc: opened.doc,
        epoch: row.epoch,
        format_version: row.format_version,
        kind: row.kind,
        owner: row.owner,
        status: row.status,
        dirty: opened.replayed,
        version: 0,
        persisted_version: 0,
        lease: LeaseBook::new(state.config.lease_ms),
        log: opened.log,
        clients: 0,
        retired: false,
        shutting_down: false,
        base_len,
        // A log left from before a restart may repeat the row's state; counting it all is safe.
        log_mark: 0,
        unsaved_bytes: opened.unsaved_bytes,
    };
    let room = Arc::new(Room {
        item_id,
        project_id,
        saving: tokio::sync::Mutex::new(()),
        log_io: tokio::sync::Mutex::new(()),
        writer_db: tokio::sync::Mutex::new(()),
        log_handle,
        inner: tokio::sync::Mutex::new(inner),
        tx: tokio::sync::broadcast::channel(BROADCAST_CAPACITY).0,
    });
    Ok(state.hub.insert_if_absent(room))
}

/// Snapshot taken under `log_io` before writing the room's state to storage.
struct SaveSnapshot {
    bytes: Vec<u8>,
    epoch: i64,
    version: u64,
    mark: u64,
    unsaved_bytes: u64,
}

async fn snapshot_for_save(room: &Room) -> Result<Option<SaveSnapshot>, String> {
    let _log_io = room.log_io.lock().await;
    let (bytes, epoch, version, unsaved_bytes) = {
        let inner = room.inner.lock().await;
        if !inner.dirty {
            return Ok(None);
        }
        (
            encode_full(&inner.doc),
            inner.epoch,
            inner.version,
            inner.unsaved_bytes,
        )
    };
    let handle = room.log_handle.clone();
    let mark = tokio::task::spawn_blocking(move || handle.byte_len())
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())?;
    Ok(Some(SaveSnapshot {
        bytes,
        epoch,
        version,
        mark,
        unsaved_bytes,
    }))
}

/// Saves the room's full state and empties its log, when anything changed since the last save.
pub async fn persist_room(state: &CollabState, room: &Room) -> Result<(), String> {
    // One save at a time per room: otherwise an older snapshot could be written after a newer one.
    let _saving = room.saving.lock().await;
    let Some(snap) = snapshot_for_save(room).await? else {
        return Ok(());
    };
    // The room lock is released during the store write, so clients keep sending updates.
    if let Err(err) = state
        .store
        .save_state(&room.item_id, snap.epoch, &snap.bytes)
        .await
    {
        // A room opened from a row read before a restore can never save: retire it so its
        // clients rejoin at the row's epoch, instead of editing a doc that is never kept.
        if let Ok(Some(row)) = state.store.load(&room.item_id).await
            && row.epoch != snap.epoch
        {
            retire(state, room, row.epoch).await?;
        }
        return Err(err);
    }
    finish_persist(room, &snap).await
}

async fn finish_persist(room: &Room, snap: &SaveSnapshot) -> Result<(), String> {
    let _log_io = room.log_io.lock().await;
    let saved_len = u64::try_from(snap.bytes.len()).unwrap_or(u64::MAX);
    let same_version = {
        let mut inner = room.inner.lock().await;
        // A restore during the save retired this room: its log file is now the new room's.
        if inner.retired {
            return Ok(());
        }
        inner.base_len = saved_len;
        inner.log_mark = snap.mark;
        inner.unsaved_bytes = inner.unsaved_bytes.saturating_sub(snap.unsaved_bytes);
        inner.persisted_version = inner.persisted_version.max(snap.version);
        inner.version == snap.version
    };
    if !same_version {
        return maybe_compact_log(room, saved_len).await;
    }
    let handle = room.log_handle.clone();
    tokio::task::spawn_blocking(move || handle.truncate())
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())?;
    let mut inner = room.inner.lock().await;
    if !inner.retired {
        inner.log_mark = 0;
        if inner.version == snap.version {
            inner.unsaved_bytes = 0;
            inner.dirty = false;
        }
    }
    Ok(())
}

async fn maybe_compact_log(room: &Room, saved_len: u64) -> Result<(), String> {
    let handle = room.log_handle.clone();
    let log_len = tokio::task::spawn_blocking(move || handle.byte_len())
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())?;
    if log_len <= saved_len.saturating_mul(2) {
        return Ok(());
    }
    let (full, compacted_unsaved, compacted_version) = {
        let inner = room.inner.lock().await;
        if inner.retired {
            return Ok(());
        }
        (encode_full(&inner.doc), inner.unsaved_bytes, inner.version)
    };
    let full_len = u64::try_from(full.len()).unwrap_or(u64::MAX);
    let handle = room.log_handle.clone();
    tokio::task::spawn_blocking(move || handle.replace_with(&full))
        .await
        .map_err(|err| err.to_string())?
        .map_err(|err| err.to_string())?;
    let mut inner = room.inner.lock().await;
    if !inner.retired {
        let added_during_compact = inner.unsaved_bytes.saturating_sub(compacted_unsaved);
        inner.base_len = 0;
        inner.log_mark = 0;
        inner.unsaved_bytes = full_len.saturating_add(added_during_compact);
        inner.persisted_version = inner.persisted_version.max(compacted_version);
    }
    Ok(())
}

/// Drops the room from the hub when nobody is connected and nothing is unsaved. A closing room
/// stays until `sweep_closing` settles it, or it would never be swept.
async fn evict_if_idle(state: &CollabState, room: &Arc<Room>) {
    let inner = room.inner.lock().await;
    // Checked under the room lock, so a client joining now cannot miss the removal.
    if inner.clients == 0 && !inner.dirty && inner.status != DocStatus::Closing {
        state.hub.remove_if_same(room);
    }
}

/// Counts a client into `room` and returns its subscription, the epoch and the format version.
/// `None` when the room is no longer the open one. Under the room lock, so a removal cannot land
/// between the check and the count.
pub async fn admit(
    hub: &Hub,
    room: &Arc<Room>,
) -> Option<(tokio::sync::broadcast::Receiver<Event>, i64, i64)> {
    let mut inner = room.inner.lock().await;
    if !hub.is_current(room) {
        return None;
    }
    inner.clients += 1;
    Some((room.tx.subscribe(), inner.epoch, inner.format_version))
}

/// Drops `room` from the hub when no client is counted into it. Under the room lock, so a client
/// cannot be admitted between the check and the removal.
pub async fn remove_if_idle(hub: &Hub, room: &Arc<Room>) {
    let inner = room.inner.lock().await;
    if inner.clients == 0 {
        hub.remove_if_same(room);
    }
}

/// Marks every open room as shutting down so detached WebSockets cannot apply
/// further updates, and broadcasts a close event before the final `persist_all`.
pub async fn shutdown_rooms(state: &CollabState) {
    for room in state.hub.rooms() {
        {
            let mut inner = room.inner.lock().await;
            inner.shutting_down = true;
        }
        room.send(Event::Close(event_json("shutdown")));
    }
}

/// Saves every open room, then forgets the idle ones. Errors are logged and skipped.
pub async fn persist_all(state: &CollabState) {
    for room in state.hub.rooms() {
        if let Err(err) = persist_room(state, &room).await {
            eprintln!("persist {}: {err}", room.item_id);
        }
        evict_if_idle(state, &room).await;
    }
}

/// Replays every update log at startup. Returns how many docs were recovered.
pub async fn recover(state: &CollabState) -> usize {
    let log_dir = state.config.log_dir.clone();
    let ids = match tokio::task::spawn_blocking(move || list_logs(&log_dir)).await {
        Ok(Ok(ids)) => ids,
        Ok(Err(err)) => {
            eprintln!("list update logs: {err}");
            return 0;
        }
        Err(err) => {
            eprintln!("list update logs task failed: {err}");
            return 0;
        }
    };
    let mut recovered = 0;
    for item_id in ids {
        match recover_one(state, &item_id).await {
            Ok(true) => recovered += 1,
            Ok(false) => {}
            Err(err) => eprintln!("recover {item_id}: {err}"),
        }
    }
    recovered
}

/// Recovers one logged doc; `false` when its row is gone and the log was deleted.
async fn recover_one(state: &CollabState, item_id: &str) -> Result<bool, String> {
    let Some(row) = state.store.load(item_id).await? else {
        let log_dir = state.config.log_dir.clone();
        let id = item_id.to_owned();
        tokio::task::spawn_blocking(move || remove_log(&log_dir, &id))
            .await
            .map_err(|err| err.to_string())??;
        return Ok(false);
    };
    let closing = row.status == DocStatus::Closing;
    let room = open_room(state, row).await?;
    persist_room(state, &room).await?;
    // A closing room stays open for `sweep_closing` to settle.
    if !closing {
        let _ = state.hub.remove(item_id);
    }
    Ok(true)
}

/// Saves the open rooms every `persist_every`, forever. The first immediate tick is skipped.
#[must_use]
pub fn spawn_persist_loop(state: Arc<CollabState>) -> tokio::task::JoinHandle<()> {
    spawn_persist_task(state, None)
}

/// Saves the open rooms every `persist_every` until `shutdown` signals `true` (or its sender drops).
#[must_use]
pub fn spawn_persist_loop_until(
    state: Arc<CollabState>,
    shutdown: tokio::sync::watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    spawn_persist_task(state, Some(shutdown))
}

fn spawn_persist_task(
    state: Arc<CollabState>,
    mut shutdown: Option<tokio::sync::watch::Receiver<bool>>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(state.config.persist_every);
        let _ = ticker.tick().await;
        loop {
            let stop = async {
                match shutdown.as_mut() {
                    Some(rx) => rx.changed().await.is_err() || *rx.borrow(),
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                _ = ticker.tick() => {
                    persist_all(&state).await;
                    sweep_closing(&state).await;
                }
                should_stop = stop => {
                    if should_stop {
                        break;
                    }
                }
            }
        }
    })
}

/// Deletes a shared doc: its row, its log and its open room. Open clients are told it closed.
pub async fn close_doc(state: &CollabState, item_id: &str) -> Result<(), String> {
    state.store.delete(item_id).await?;
    let log_dir = state.config.log_dir.clone();
    let id = item_id.to_owned();
    tokio::task::spawn_blocking(move || remove_log(&log_dir, &id))
        .await
        .map_err(|err| err.to_string())??;
    if let Some(room) = state.hub.remove(item_id) {
        room.send(Event::Close(event_json("closed")));
    }
    Ok(())
}

/// Finishes unshares that nothing can complete: a closing room with no live lease (its holder
/// stalled or died before `lease.final`) is closed. Errors are logged and the room is retried.
pub async fn sweep_closing(state: &CollabState) {
    let now = state.clock.now_ms();
    for room in state.hub.rooms() {
        let stranded = {
            let inner = room.inner.lock().await;
            inner.status == DocStatus::Closing && inner.lease.live_holder(now).is_none()
        };
        if stranded && let Err(err) = close_doc(state, &room.item_id).await {
            eprintln!("sweep {}: {err}", room.item_id);
        }
    }
}

/// Replaces a doc's state, bumps its epoch and drops the open room so clients rejoin.
/// Returns the new epoch. Once the state is replaced the restore has happened, so a log that
/// could not be emptied is logged, not returned: `retire` marks it stale instead.
pub async fn restore(
    state: &CollabState,
    item_id: &str,
    kind: &str,
    bytes: &[u8],
) -> Result<i64, String> {
    let new_epoch = state.store.replace_state(item_id, kind, bytes).await?;
    if let Some(room) = state.hub.get(item_id)
        && let Err(err) = retire(state, &room, new_epoch).await
    {
        eprintln!("restore {item_id}: old log not emptied, marked stale: {err}");
    }
    Ok(new_epoch)
}

/// Ends `room` for a newer `epoch`: empties its log, drops it from the hub and tells its clients
/// to rejoin. One critical section: an update applied after it sees `retired` and is refused, so
/// nothing reaches the log the next room replays. When the log cannot be emptied it is marked
/// stale (before the room leaves the hub), so the next open cuts it rather than replay it, and
/// deleted.
async fn retire(state: &CollabState, room: &Room, epoch: i64) -> Result<(), String> {
    let _log_io = room.log_io.lock().await;
    let handle = room.log_handle.clone();
    let log_dir: PathBuf = state.config.log_dir.clone();
    let item_id = room.item_id.clone();
    let (cleared, marked_stale) = tokio::task::spawn_blocking(move || match handle.truncate() {
        Ok(()) => (Ok(()), false),
        Err(err) => {
            let msg = err.to_string();
            let res = remove_log(&log_dir, &item_id).map_err(|_| msg);
            (res, true)
        }
    })
    .await
    .map_err(|err| err.to_string())?;
    {
        let mut inner = room.inner.lock().await;
        if marked_stale {
            // Marked even when the delete works: on Windows the file stays until this
            // handle drops, so the next open may still see it. Cutting an empty log is free.
            state.hub.mark_stale_log(&room.item_id);
        }
        inner.dirty = false;
        inner.retired = true;
        inner.unsaved_bytes = 0;
        state.hub.remove_if_same(room);
    }
    room.send(Event::Close(rejoin_json(epoch)));
    cleared
}
