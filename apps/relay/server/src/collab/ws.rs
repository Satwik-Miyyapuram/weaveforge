//! The co-editing socket: checks the caller, then relays and stores Yjs updates.
#![allow(
    clippy::result_large_err,
    reason = "handlers return an early axum Response as the error"
)]

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::json;
use tokio::sync::broadcast;
use yrs::updates::decoder::Decode;
use yrs::{ReadTxn, StateVector, Transact, Update};

use crate::collab::comment_gate::touches_only_comments;
use crate::collab::hub::{self, Event, Room, RoomInner};
use crate::collab::lease::LeaseReply;
use crate::collab::protocol::{self, Control, Incoming};
use crate::collab::quota::QuotaGuard;
use crate::collab::store::{DocRow, DocStatus};
use crate::collab::update_log::is_safe_item_id;
use crate::collab::{CollabState, Permission};

const STORAGE_FAILED: &str = "Storage failed.";
/// Largest client message the socket accepts; a larger one closes the socket.
pub(crate) const MAX_MESSAGE_BYTES: usize = 2 * 1024 * 1024;
/// Largest awareness (presence) frame relayed to the others; larger ones are dropped.
const MAX_RELAY_BYTES: usize = 64 * 1024;
/// Awareness frames one client may relay per second; the rest are dropped.
const MAX_RELAYS_PER_SEC: u32 = 100;
/// SyncStep1 replies one client may get back to back; one more comes back each second.
const SYNC_STEP1_BURST: i64 = 3;
/// Full resyncs one client may get after lost updates back to back; one more each second.
const RESYNC_BURST: i64 = 1;
/// How often a held-back resync or SyncStep1 reply is retried.
const RETRY_EVERY: Duration = Duration::from_millis(250);
/// How often the server pings a client, so a silent dead peer is noticed.
const PING_EVERY: Duration = Duration::from_secs(30);
/// A client heard from for this long (no frame, not even a pong) is dropped.
const IDLE_LIMIT: Duration = Duration::from_secs(90);
/// Largest document a room grows to; an update past it is refused.
const MAX_DOC_BYTES: u64 = 64 * 1024 * 1024;
/// Document updates one client may send back to back; past it the socket is closed with
/// `rate-limited` (the client rejoins and resyncs). Typing sends far fewer.
pub const UPDATE_BURST: i64 = 500;
/// One update token comes back this often (100 per second sustained).
pub const UPDATE_PERIOD_MS: i64 = 10;

/// Whether a client silent for `silent` should be dropped.
fn idle_too_long(silent: Duration) -> bool {
    silent >= IDLE_LIMIT
}

/// Whether an `update` of this many bytes would grow a doc of `base` saved bytes plus `log`
/// logged bytes past the cap.
fn doc_too_large(base: u64, log: u64, update: usize) -> bool {
    let update = u64::try_from(update).unwrap_or(u64::MAX);
    base.saturating_add(log).saturating_add(update) > MAX_DOC_BYTES
}

/// What the socket loop woke up for.
enum Next {
    /// A frame from the client (`None` or an error: the socket is gone).
    Frame(Option<Result<Message, axum::Error>>),
    /// An event from the room.
    Event(Result<Event, broadcast::error::RecvError>),
    /// The grant timer fired: the client's access is re-read even if it sent nothing.
    GrantCheck,
    /// The retry timer fired: a held-back resync or SyncStep1 reply may be due now.
    Retry,
    /// The ping timer fired: drop a client gone silent, else ping it.
    Ping,
}

/// One connected client's view of the document.
struct Client {
    id: u64,
    user: String,
    permission: Permission,
    read_only: bool,
    client_format: i64,
    format_version: i64,
    /// When the grant was last checked (Unix ms).
    last_check: i64,
    /// Start of the current one-second relay window (Unix ms).
    relay_window: i64,
    /// Awareness frames relayed in the current window.
    relay_count: u32,
    /// How far the SyncStep1 tokens are spent (Unix ms); see `take_sync_slot`.
    sync_spent_to: i64,
    /// How far the resync tokens are spent (Unix ms); see `take_resync_slot`.
    resync_spent_to: i64,
    /// A lag dropped updates, and the resync it asked for was held back by the budget.
    resync_pending: bool,
    /// The newest SyncStep1 the budget held back; the retry tick answers it.
    deferred_sv: Option<StateVector>,
    /// When the session token stops being valid (Unix ms); `None`: never.
    expires_at: Option<i64>,
    /// How far the update tokens are spent (Unix ms); see `take_update_slot`.
    update_spent_to: i64,
}

impl Client {
    fn new(
        id: u64,
        user: String,
        permission: Permission,
        client_format: i64,
        format_version: i64,
        now: i64,
        expires_at: Option<i64>,
    ) -> Self {
        Self {
            id,
            user,
            permission,
            read_only: read_only_for(permission, client_format, format_version),
            client_format,
            format_version,
            last_check: now,
            relay_window: now,
            relay_count: 0,
            sync_spent_to: now.saturating_sub(SYNC_STEP1_BURST * 1_000),
            resync_spent_to: now.saturating_sub(RESYNC_BURST * 1_000),
            resync_pending: false,
            deferred_sv: None,
            expires_at,
            update_spent_to: now.saturating_sub(UPDATE_BURST * UPDATE_PERIOD_MS),
        }
    }

    /// Whether the session token has expired at `now`. No skew grace: the auth server
    /// refuses the token at `exp` by its own clock, and the client refreshes before `exp`, so a
    /// relay clock a few seconds off only moves the reconnect by that much.
    fn expired(&self, now: i64) -> bool {
        self.expires_at.is_some_and(|at| at <= now)
    }

    /// Takes one update token (burst `UPDATE_BURST`, one back per `UPDATE_PERIOD_MS`).
    fn take_update_slot(&mut self, now: i64) -> bool {
        take_token(
            &mut self.update_spent_to,
            now,
            UPDATE_BURST,
            UPDATE_PERIOD_MS,
        )
    }

    /// Takes one SyncStep1 token (burst `SYNC_STEP1_BURST`, one back per second).
    /// Each reply encodes a diff under the room lock, so a flood would stall the room.
    fn take_sync_slot(&mut self, now: i64) -> bool {
        take_token(&mut self.sync_spent_to, now, SYNC_STEP1_BURST, 1_000)
    }

    /// Takes one full-resync token (burst `RESYNC_BURST`, one back per second). A resync
    /// sends the whole document, so a client whose updates keep lagging must not get one each time.
    fn take_resync_slot(&mut self, now: i64) -> bool {
        take_token(&mut self.resync_spent_to, now, RESYNC_BURST, 1_000)
    }

    /// True when a deferred SyncStep1 or resync is waiting, so the retry tick must run.
    fn retry_needed(&self) -> bool {
        self.resync_pending || self.deferred_sv.is_some()
    }

    /// Whether a SyncStep1 token is free now, without taking it.
    fn sync_slot_ready(&self, now: i64) -> bool {
        token_ready(self.sync_spent_to, now, SYNC_STEP1_BURST, 1_000)
    }

    /// Whether a resync token is free now, without taking it.
    fn resync_slot_ready(&self, now: i64) -> bool {
        token_ready(self.resync_spent_to, now, RESYNC_BURST, 1_000)
    }

    /// Counts one relayed frame against this client's per-second budget.
    fn take_relay_slot(&mut self, now: i64) -> bool {
        if now.saturating_sub(self.relay_window) >= 1_000 {
            self.relay_window = now;
            self.relay_count = 0;
        }
        self.relay_count += 1;
        self.relay_count <= MAX_RELAYS_PER_SEC
    }

    /// Takes a fresh grant check result.
    fn grant(&mut self, permission: Permission, now: i64) {
        self.permission = permission;
        self.read_only = read_only_for(permission, self.client_format, self.format_version);
        self.last_check = now;
    }
}

/// Takes one token from a bucket of `burst` tokens that refills one per `period_ms`.
/// `spent_to` is the time (Unix ms) up to which tokens are spent; idle time banks at most `burst`.
fn take_token(spent_to: &mut i64, now: i64, burst: i64, period_ms: i64) -> bool {
    let floor = now.saturating_sub(burst * period_ms);
    let spent = (*spent_to).max(floor);
    if now.saturating_sub(spent) < period_ms {
        *spent_to = spent;
        return false;
    }
    *spent_to = spent + period_ms;
    true
}

/// Whether `take_token` would succeed now, leaving the bucket as it is.
fn token_ready(spent_to: i64, now: i64, burst: i64, period_ms: i64) -> bool {
    let mut spent = spent_to;
    take_token(&mut spent, now, burst, period_ms)
}

/// Read-only when the caller may not write, or is on an older format than the doc.
fn read_only_for(permission: Permission, client_format: i64, format_version: i64) -> bool {
    !permission.can_write() || client_format < format_version
}

/// A JSON error reply sent before the socket upgrade.
fn refuse(status: StatusCode, message: &str) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        json!({ "error": message }).to_string(),
    )
        .into_response()
}

/// GET /collab/ws/{item_id}?epoch=N&format=F
pub async fn ws_handler(
    State(state): State<Arc<CollabState>>,
    Path(item_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let (user, expires_at) = match sign_in(&state, &headers).await {
        Ok(signed_in) => signed_in,
        Err(refusal) => return refusal,
    };
    // An id that cannot name a log file cannot be a document, so refuse it before any work.
    if !is_safe_item_id(&item_id) {
        return refuse(StatusCode::NOT_FOUND, "No such document.");
    }
    let row = match state.store.load(&item_id).await {
        Ok(Some(row)) => row,
        Ok(None) => return refuse(StatusCode::NOT_FOUND, "No such document."),
        Err(error) => {
            eprintln!("collab load {item_id}: {error}");
            return refuse(StatusCode::INTERNAL_SERVER_ERROR, STORAGE_FAILED);
        }
    };
    if row.kind == "feed" {
        return refuse(StatusCode::CONFLICT, "Feeds are not co-edited.");
    }
    // A closing doc is being deleted: only its owner may still connect (to finish the close).
    if row.status == DocStatus::Closing && row.owner != user {
        return refuse(StatusCode::FORBIDDEN, "No access.");
    }
    let permission = match state.store.access(&item_id, &user).await {
        Ok(Some(permission)) => permission,
        Ok(None) => return refuse(StatusCode::FORBIDDEN, "No access."),
        Err(error) => {
            eprintln!("collab access {item_id}: {error}");
            return refuse(StatusCode::INTERNAL_SERVER_ERROR, STORAGE_FAILED);
        }
    };
    let query_epoch = query
        .get("epoch")
        .and_then(|value| value.parse::<i64>().ok());
    let query_format = query
        .get("format")
        .and_then(|value| value.parse::<i64>().ok());
    // Taken last, so a refused join holds no slot; the guard lives as long as the socket.
    let slot = match state.hub.quota().acquire(&user, &item_id) {
        Ok(slot) => slot,
        Err(reason) => return refuse(StatusCode::TOO_MANY_REQUESTS, reason),
    };
    let caller = Caller {
        user,
        permission,
        expires_at,
        _slot: slot,
    };
    ws.protocols([protocol::SUBPROTOCOL])
        .max_message_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| run_client(state, row, caller, query_epoch, query_format, socket))
}

/// The signed-in user behind a socket, and the quota slot it holds.
struct Caller {
    user: String,
    permission: Permission,
    /// When the session token stops being valid (Unix ms); `None`: never.
    expires_at: Option<i64>,
    /// Given back when the socket ends.
    _slot: QuotaGuard,
}

/// The user and token expiry from the socket's protocol header, or the refusal to send.
async fn sign_in(
    state: &CollabState,
    headers: &HeaderMap,
) -> Result<(String, Option<i64>), Response> {
    let token = headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|value| value.to_str().ok())
        .and_then(protocol::token_from_protocols);
    let Some(token) = token else {
        return Err(refuse(StatusCode::UNAUTHORIZED, "Not signed in."));
    };
    let Some(user) = state.auth.user_for(token).await else {
        return Err(refuse(StatusCode::UNAUTHORIZED, "Invalid session."));
    };
    let expires_at = state.auth.expires_at_ms(token);
    if expires_at.is_some_and(|at| at <= state.clock.now_ms()) {
        return Err(refuse(StatusCode::UNAUTHORIZED, "Session expired."));
    }
    Ok((user, expires_at))
}

/// Joins the room, greets the client, runs the loop, then leaves.
async fn run_client(
    state: Arc<CollabState>,
    row: DocRow,
    caller: Caller,
    query_epoch: Option<i64>,
    query_format: Option<i64>,
    mut socket: WebSocket,
) {
    // `_slot` stays bound until the socket ends, then gives the quota slot back.
    let Caller {
        user,
        permission,
        expires_at,
        _slot,
    } = caller;
    let item_id = row.item_id.clone();
    let room = match hub::open_room(&state, row).await {
        Ok(room) => room,
        Err(error) => {
            eprintln!("collab open {item_id}: {error}");
            close(&mut socket).await;
            return;
        }
    };
    let id = state.hub.next_client_id();
    let now = state.clock.now_ms();
    // A room evicted since it was opened is refused: the client reconnects and gets a fresh one.
    let Some((mut rx, epoch, format_version)) = hub::admit(&state.hub, &room).await else {
        close(&mut socket).await;
        return;
    };
    let mut client = Client::new(
        id,
        user,
        permission,
        query_format.unwrap_or(format_version),
        format_version,
        now,
        expires_at,
    );
    if greet(&mut socket, &client, epoch, query_epoch).await {
        pump(&state, &room, &mut client, &mut socket, &mut rx).await;
    }
    close(&mut socket).await;
    leave(&state, &room).await;
}

/// Sends `rejoin` (stale epoch: false) or `hello` (true).
async fn greet(
    socket: &mut WebSocket,
    client: &Client,
    epoch: i64,
    query_epoch: Option<i64>,
) -> bool {
    if query_epoch.is_some_and(|wanted| wanted != epoch) {
        let _ = send_text(socket, protocol::rejoin_json(epoch)).await;
        return false;
    }
    let hello = protocol::hello_json(
        epoch,
        client.format_version,
        client.permission,
        client.read_only,
    );
    send_text(socket, hello).await
}

/// Relays frames until the client or the room says stop.
async fn pump(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
    rx: &mut broadcast::Receiver<Event>,
) {
    // A zero period would panic in `interval`; the floor only guards a misconfiguration.
    let period = state.config.grant_check_every.max(Duration::from_millis(1));
    let mut grant_timer = tokio::time::interval(period);
    // The first tick is immediate, and the grant was just checked at join: skip it.
    let _ = grant_timer.tick().await;
    // The retry tick runs only while a held-back reply waits (`retry_needed`); a tick that
    // came due while idle is skipped rather than fired in a burst when the wait starts.
    let mut retry_timer = tokio::time::interval(RETRY_EVERY);
    retry_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let _ = retry_timer.tick().await;
    // Real time, not the state clock: a dead peer that never closes its TCP side would
    // otherwise hold its room slot (and the room) open forever.
    let mut ping_timer = tokio::time::interval(PING_EVERY);
    let _ = ping_timer.tick().await;
    let mut last_heard = tokio::time::Instant::now();
    loop {
        // Drain room events (including this client's own ignored broadcasts and revoke/close
        // signals) before reading the next incoming frame, so a client sending a burst past
        // `BROADCAST_CAPACITY` cannot lag on its own broadcasts and trigger a full-doc resync
        // deadlock on its own socket.
        let next = tokio::select! {
            biased;
            event = rx.recv() => Next::Event(event),
            frame = socket.recv() => Next::Frame(frame),
            _ = grant_timer.tick() => Next::GrantCheck,
            _ = retry_timer.tick(), if client.retry_needed() => Next::Retry,
            _ = ping_timer.tick() => Next::Ping,
        };
        // Checked on every wake, before the frame is handled; the grant tick wakes idle sockets.
        if client.expired(state.clock.now_ms()) {
            let _ = send_text(socket, protocol::denied_json("token-expired")).await;
            break;
        }
        let keep_going = match next {
            Next::Frame(Some(Ok(message))) => {
                last_heard = tokio::time::Instant::now();
                on_message(state, room, client, socket, message).await
            }
            Next::Frame(_) => false,
            Next::Event(Ok(event)) => on_event(state, room, client, socket, event).await,
            // A lag can drop the Recheck event a revoke sent, so re-read access now.
            // It also dropped updates, so send the whole document again (F97-P1-2), but
            // at most once per RESYNC window; a held-back resync goes out from the retry tick.
            Next::Event(Err(broadcast::error::RecvError::Lagged(_))) => {
                if !recheck(state, room, client, socket).await {
                    false
                } else if client.take_resync_slot(state.clock.now_ms()) {
                    resync(room, socket).await
                } else {
                    client.resync_pending = true;
                    true
                }
            }
            Next::Event(Err(broadcast::error::RecvError::Closed)) => false,
            Next::GrantCheck => recheck(state, room, client, socket).await,
            Next::Retry => flush_deferred(state, room, client, socket).await,
            Next::Ping => {
                !idle_too_long(last_heard.elapsed())
                    && send(socket, Message::Ping(Vec::<u8>::new().into())).await
            }
        };
        if !keep_going {
            break;
        }
    }
}

/// Handles one frame from the client; false to leave.
async fn on_message(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
    message: Message,
) -> bool {
    match message {
        Message::Binary(bytes) => on_binary(state, room, client, socket, bytes.to_vec()).await,
        Message::Text(text) => on_text(state, room, client, socket, text.as_str()).await,
        Message::Close(_) => false,
        Message::Ping(_) | Message::Pong(_) => true,
    }
}

/// Handles one y-sync frame from the client.
async fn on_binary(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
    bytes: Vec<u8>,
) -> bool {
    match protocol::classify(&bytes) {
        None | Some(Incoming::Ignore) => true,
        Some(Incoming::SyncStep1(sv)) => {
            if !client.take_sync_slot(state.clock.now_ms()) {
                // Keep the newest state vector; the retry tick answers it once a token is back.
                client.deferred_sv = Some(sv);
                return true;
            }
            // This reply answers the newest state vector, so an older deferred one is stale.
            client.deferred_sv = None;
            let diff = diff_for(room, &sv).await;
            send(socket, Message::Binary(protocol::sync_step2(diff).into())).await
        }
        Some(Incoming::Relay) => {
            // Presence is not stored, so an oversized or flooding client only costs the others.
            if bytes.len() > MAX_RELAY_BYTES || !client.take_relay_slot(state.clock.now_ms()) {
                return true;
            }
            room.send(Event::Binary {
                from: client.id,
                bytes,
            });
            true
        }
        Some(Incoming::Update(update)) => on_update(state, room, client, socket, update).await,
    }
}

/// Sends what the rate limits held back, once their tokens are back: a pending resync, and
/// the newest SyncStep1 that arrived while the SyncStep1 budget was spent.
async fn flush_deferred(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
) -> bool {
    let now = state.clock.now_ms();
    let resync_due = client.resync_pending && client.resync_slot_ready(now);
    let step1_due = client.deferred_sv.is_some() && client.sync_slot_ready(now);
    if !resync_due && !step1_due {
        return true;
    }
    // Access may have been revoked while the reply was held back; re-check before sending.
    if !recheck(state, room, client, socket).await {
        return false;
    }
    let now = state.clock.now_ms();
    if resync_due && client.take_resync_slot(now) {
        client.resync_pending = false;
        if !resync(room, socket).await {
            return false;
        }
    }
    if step1_due
        && client.take_sync_slot(now)
        && let Some(sv) = client.deferred_sv.take()
    {
        let diff = diff_for(room, &sv).await;
        return send(socket, Message::Binary(protocol::sync_step2(diff).into())).await;
    }
    true
}

/// Sends the whole document as a sync step 2, for a client whose updates were
/// dropped; y-sync merges it, so what it already had is not doubled.
async fn resync(room: &Room, socket: &mut WebSocket) -> bool {
    let whole = diff_for(room, &StateVector::default()).await;
    send(socket, Message::Binary(protocol::sync_step2(whole).into())).await
}

/// The part of the document the peer is missing.
async fn diff_for(room: &Room, sv: &StateVector) -> Vec<u8> {
    let inner = room.inner.lock().await;
    let txn = inner.doc.transact();
    txn.encode_diff_v1(sv)
}

/// Checks the grant, then logs, applies and broadcasts one document update.
async fn on_update(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
    update: Vec<u8>,
) -> bool {
    if !state.hub.is_current(room) {
        // Evicted or replaced (restore): the update would be logged to a room nobody saves.
        let _ = send_text(socket, protocol::denied_json("stale")).await;
        return false;
    }
    let now = state.clock.now_ms();
    // Each update is fsynced to the log under the room lock, so a flood would stall the room.
    if !client.take_update_slot(now) {
        let _ = send_text(socket, protocol::denied_json("rate-limited")).await;
        return false;
    }
    if now.saturating_sub(client.last_check) >= state.config.grant_cache_ms {
        match state.store.access(&room.item_id, &client.user).await {
            Ok(Some(permission)) => apply_grant(state, room, client, permission, now).await,
            Ok(None) => {
                let _ = send_text(socket, protocol::denied_json("revoked")).await;
                return false;
            }
            Err(error) => {
                // Fail closed: without a fresh grant check the update is not applied.
                eprintln!("collab access {}: {error}", room.item_id);
                let _ = send_text(socket, protocol::denied_json("storage")).await;
                return false;
            }
        }
    }
    // A commenter stays read only for the text; its updates may touch only the comments.
    let comments_only = client.read_only || !client.permission.can_write();
    if comments_only && !may_comment(client) {
        return send_text(socket, protocol::denied_json("read-only")).await;
    }
    let outcome = {
        let mut inner = room.inner.lock().await;
        apply_locked(
            &mut inner,
            &update,
            comments_only.then_some(client.user.as_str()),
        )
    };
    match outcome {
        Ok(version) => {
            if let Err(error) = append_log_async(room, version, update.clone()).await {
                eprintln!("collab log append {}: {error}", room.item_id);
                let _ = send_text(socket, protocol::denied_json("storage")).await;
                return false;
            }
            room.send(Event::Binary {
                from: client.id,
                bytes: protocol::update_frame(update),
            });
            true
        }
        // A restore replaced the room while the grant was checked: leave, as the check above does.
        Err("stale") => {
            let _ = send_text(socket, protocol::denied_json("stale")).await;
            false
        }
        Err(reason) => send_text(socket, protocol::denied_json(reason)).await,
    }
}

/// Offloads the fsynced log append to the blocking pool under `room.log_io` so the room
/// mutex and Tokio worker threads are never blocked on disk syncs. Skips appending when
/// `finish_persist` or log compaction already covered `version` or the room was retired.
async fn append_log_async(room: &Room, version: u64, update: Vec<u8>) -> std::io::Result<()> {
    let _log_io = room.log_io.lock().await;
    {
        let inner = room.inner.lock().await;
        if inner.retired || version <= inner.persisted_version {
            return Ok(());
        }
    }
    let handle = room.log_handle.clone();
    tokio::task::spawn_blocking(move || handle.append(&update))
        .await
        .map_err(std::io::Error::other)?
}

/// Whether a read-only client may still send comment updates: it has comment access and
/// is on the doc's format.
fn may_comment(client: &Client) -> bool {
    client.permission.can_comment() && client.client_format >= client.format_version
}

/// Decodes and applies one update in memory; returns the new room version on success,
/// or the reason string to tell the client on refusal.
/// From a `commenter`, an update that changes anything but their own comments is refused.
fn apply_locked(
    inner: &mut RoomInner,
    update: &[u8],
    commenter: Option<&str>,
) -> Result<u64, &'static str> {
    if inner.retired {
        return Err("stale");
    }
    if inner.shutting_down {
        return Err("shutdown");
    }
    if inner.status == DocStatus::Closing {
        return Err("closing");
    }
    if doc_too_large(inner.base_len, inner.unsaved_bytes, update.len()) {
        return Err("too-large");
    }
    if let Some(author) = commenter
        && !touches_only_comments(&inner.doc, update, author)
    {
        return Err("read-only");
    }
    let decoded = Update::decode_v1(update).map_err(|_| "bad-update")?;
    // Applied before logging, so a record that cannot apply never reaches the log
    // (a bad record there would make the doc unrecoverable on restart).
    inner
        .doc
        .transact_mut()
        .apply_update(decoded)
        .map_err(|_| "bad-update")?;
    inner.dirty = true;
    inner.version = inner.version.saturating_add(1);
    let added = u64::try_from(update.len()).unwrap_or(u64::MAX);
    inner.unsaved_bytes = inner.unsaved_bytes.saturating_add(added);
    Ok(inner.version)
}

/// Handles one lease or other text frame from the client.
async fn on_text(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
    text: &str,
) -> bool {
    let Some(control) = protocol::parse_control(text) else {
        return true;
    };
    match control {
        Control::Acquire { device } => acquire(state, room, client, socket, &device).await,
        Control::Renew { device } => {
            // A demoted holder cannot extend the lease it no longer may hold.
            if !client.permission.can_hold_lease() {
                return send_text(socket, protocol::lease_reply_json(&LeaseReply::Lost)).await;
            }
            let reply = {
                let mut inner = room.inner.lock().await;
                inner
                    .lease
                    .renew(&device, &client.user, state.clock.now_ms())
            };
            send_text(socket, protocol::lease_reply_json(&reply)).await
        }
        Control::Release { device } => {
            let _ = release_lease(state, room, &device, &client.user).await;
            true
        }
        Control::Final { device } => {
            let (released, closing) = release_lease(state, room, &device, &client.user).await;
            if released
                && closing
                && let Err(error) = hub::close_doc(state, &room.item_id).await
            {
                eprintln!("collab close {}: {error}", room.item_id);
            }
            true
        }
    }
}

/// Applies a fresh grant check. A holder that may no longer hold the lease gives it up here, so
/// its renew is refused and the other clients see the handover.
async fn apply_grant(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    permission: Permission,
    now: i64,
) {
    client.grant(permission, now);
    if permission.can_hold_lease() {
        return;
    }
    let _writer_db = room.writer_db.lock().await;
    let released = room.inner.lock().await.lease.release_user(&client.user);
    if released {
        if let Err(error) = state.store.set_writer(&room.item_id, None, None).await {
            eprintln!("collab writer {}: {error}", room.item_id);
        }
        room.send(Event::Text(protocol::event_json("lease.handover")));
    }
}

/// Grants or denies the write-back lease to a device.
async fn acquire(
    state: &CollabState,
    room: &Room,
    client: &Client,
    socket: &mut WebSocket,
    device: &str,
) -> bool {
    if !client.permission.can_hold_lease() {
        return send_text(socket, protocol::denied_json("read-only")).await;
    }
    let reply = {
        let _writer_db = room.writer_db.lock().await;
        let reply = {
            let mut inner = room.inner.lock().await;
            inner
                .lease
                .acquire(device, &client.user, state.clock.now_ms())
        };
        // Record the holder before telling the client it has the lease. If the record fails, the
        // grant is rolled back so no unrecorded holder blocks other devices.
        if let LeaseReply::Granted { until_ms } = reply
            && let Err(error) = state
                .store
                .set_writer(&room.item_id, Some(device), Some(until_ms))
                .await
        {
            eprintln!("collab writer {}: {error}", room.item_id);
            let _rolled_back = room.inner.lock().await.lease.release(device, &client.user);
            Err("storage")
        } else {
            Ok(reply)
        }
    };
    match reply {
        Ok(reply) => send_text(socket, protocol::lease_reply_json(&reply)).await,
        Err(reason) => send_text(socket, protocol::denied_json(reason)).await,
    }
}

/// Clears the lease when `device` and `user` hold it; returns (released, doc is closing).
async fn release_lease(state: &CollabState, room: &Room, device: &str, user: &str) -> (bool, bool) {
    let _writer_db = room.writer_db.lock().await;
    let (released, closing) = {
        let mut inner = room.inner.lock().await;
        let released = inner.lease.release(device, user);
        (released, inner.status == DocStatus::Closing)
    };
    if released {
        if let Err(error) = state.store.set_writer(&room.item_id, None, None).await {
            eprintln!("collab writer {}: {error}", room.item_id);
        }
        room.send(Event::Text(protocol::event_json("lease.handover")));
    }
    (released, closing)
}

/// Handles one room event; false to leave.
async fn on_event(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
    event: Event,
) -> bool {
    match event {
        Event::Binary { from, bytes } => {
            from == client.id || send(socket, Message::Binary(bytes.into())).await
        }
        Event::Text(text) => send_text(socket, text).await,
        Event::Close(text) => {
            let _ = send_text(socket, text).await;
            false
        }
        Event::Recheck => recheck(state, room, client, socket).await,
    }
}

/// Re-reads the caller's access after a grant was revoked; false when it is gone.
async fn recheck(
    state: &CollabState,
    room: &Room,
    client: &mut Client,
    socket: &mut WebSocket,
) -> bool {
    let now = state.clock.now_ms();
    match state.store.access(&room.item_id, &client.user).await {
        Ok(Some(permission)) => {
            apply_grant(state, room, client, permission, now).await;
            true
        }
        Ok(None) => {
            let _ = send_text(socket, protocol::denied_json("revoked")).await;
            false
        }
        Err(error) => {
            // Fail closed: a revoke that cannot be checked ends the session.
            eprintln!("collab access {}: {error}", room.item_id);
            let _ = send_text(socket, protocol::denied_json("storage")).await;
            false
        }
    }
}

/// Counts the client out; the last one out saves the document and drops the room.
async fn leave(state: &CollabState, room: &Arc<Room>) {
    let (idle, closing) = {
        let mut inner = room.inner.lock().await;
        inner.clients = inner.clients.saturating_sub(1);
        (inner.clients == 0, inner.status == DocStatus::Closing)
    };
    if !idle {
        return;
    }
    // A closing doc is being deleted; saving it again would write to a dead row.
    if !closing && let Err(error) = hub::persist_room(state, room).await {
        eprintln!("collab persist {}: {error}", room.item_id);
    }
    // Only this room is removed: a newer room for the same item must stay open.
    // A closing room stays for `sweep_closing`.
    if !closing {
        hub::remove_if_idle(&state.hub, room).await;
    }
}

/// Sends one frame; false when the socket is gone.
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    socket.send(message).await.is_ok()
}

/// Sends one text frame; false when the socket is gone.
async fn send_text(socket: &mut WebSocket, text: String) -> bool {
    send(socket, Message::Text(text.into())).await
}

/// Sends a close frame; errors mean the socket is already gone.
async fn close(socket: &mut WebSocket) {
    let _ = socket.send(Message::Close(None)).await;
}

#[cfg(test)]
mod budget_tests {
    use super::*;

    fn client_at(now: i64) -> Client {
        Client::new(1, "tester".into(), Permission::Edit, 1, 1, now, None)
    }

    #[test]
    fn update_budget_allows_the_burst_then_refills() {
        let now = 50_000;
        let mut client = client_at(now);
        for _ in 0..UPDATE_BURST {
            assert!(client.take_update_slot(now));
        }
        assert!(!client.take_update_slot(now), "past the burst");
        assert!(
            client.take_update_slot(now + UPDATE_PERIOD_MS),
            "one token back per period"
        );
        assert!(!client.take_update_slot(now + UPDATE_PERIOD_MS));
    }

    #[test]
    fn a_session_expires_at_its_exp() {
        let mut client = client_at(1_000);
        assert!(!client.expired(i64::MAX), "no expiry: never expires");
        client.expires_at = Some(2_000);
        assert!(!client.expired(1_999));
        assert!(client.expired(2_000));
    }

    #[test]
    fn a_client_is_dropped_only_after_the_idle_limit() {
        assert!(!idle_too_long(Duration::ZERO));
        assert!(!idle_too_long(IDLE_LIMIT - Duration::from_millis(1)));
        assert!(idle_too_long(IDLE_LIMIT));
        // Pings go out well before the limit, so a live client always answers in time.
        assert!(PING_EVERY * 2 < IDLE_LIMIT);
    }

    #[test]
    fn doc_cap_counts_saved_state_log_and_update() {
        assert!(!doc_too_large(0, 0, 10));
        assert!(!doc_too_large(MAX_DOC_BYTES - 10, 0, 10));
        assert!(doc_too_large(MAX_DOC_BYTES - 10, 0, 11));
        assert!(doc_too_large(MAX_DOC_BYTES / 2, MAX_DOC_BYTES / 2, 1));
        // Huge inputs saturate instead of wrapping round to "small".
        assert!(doc_too_large(u64::MAX, u64::MAX, usize::MAX));
    }

    #[test]
    fn token_bucket_refills_one_per_period() {
        // Burst 3, one token per 1000 ms: three at once, then one per second.
        let mut spent = 0;
        let now = 10_000;
        assert!(take_token(&mut spent, now, 3, 1_000));
        assert!(take_token(&mut spent, now, 3, 1_000));
        assert!(take_token(&mut spent, now, 3, 1_000));
        assert!(!take_token(&mut spent, now, 3, 1_000));
        assert!(!take_token(&mut spent, 10_999, 3, 1_000));
        assert!(take_token(&mut spent, 11_000, 3, 1_000));
    }

    #[test]
    fn token_bucket_banks_at_most_the_burst() {
        // A long idle spell must not bank more than the burst.
        let mut spent = 0;
        let now = 1_000_000;
        assert!(take_token(&mut spent, now, 3, 1_000));
        assert!(take_token(&mut spent, now, 3, 1_000));
        assert!(take_token(&mut spent, now, 3, 1_000));
        assert!(!take_token(&mut spent, now, 3, 1_000));
    }

    #[test]
    fn resync_is_limited_to_one_per_second() {
        // Base code had no resync budget, so every Lagged event sent the whole document.
        let mut client = client_at(10_000);
        assert!(client.take_resync_slot(10_000));
        assert!(!client.take_resync_slot(10_000));
        assert!(!client.take_resync_slot(10_999));
        assert!(client.take_resync_slot(11_000));
    }

    #[test]
    fn sync_step1_budget_is_three_then_one_per_second() {
        let mut client = client_at(10_000);
        assert!(client.take_sync_slot(10_000));
        assert!(client.take_sync_slot(10_000));
        assert!(client.take_sync_slot(10_000));
        assert!(!client.take_sync_slot(10_000));
        assert!(client.take_sync_slot(11_000));
    }

    #[test]
    fn retry_is_needed_only_while_a_reply_is_held_back() {
        let mut client = client_at(10_000);
        assert!(!client.retry_needed());
        client.resync_pending = true;
        assert!(client.retry_needed());
        client.resync_pending = false;
        client.deferred_sv = Some(StateVector::default());
        assert!(client.retry_needed());
        client.deferred_sv = None;
        assert!(!client.retry_needed());
    }

    #[test]
    fn readiness_checks_do_not_spend_a_token() {
        let mut client = client_at(10_000);
        assert!(client.sync_slot_ready(10_000));
        assert!(client.sync_slot_ready(10_000));
        assert!(client.take_sync_slot(10_000));
        assert!(client.take_sync_slot(10_000));
        assert!(client.take_sync_slot(10_000));
        assert!(!client.sync_slot_ready(10_000));
        assert!(client.sync_slot_ready(11_000));
    }

    #[tokio::test]
    async fn append_log_async_skips_already_persisted_versions() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let dir = std::env::temp_dir().join(format!("wf-ws-skip-{}-{nanos}", std::process::id()));
        let log = crate::collab::update_log::UpdateLog::open(&dir, "doc-1").expect("open log");
        let log_handle = log.handle();
        let inner = RoomInner {
            doc: yrs::Doc::new(),
            epoch: 1,
            format_version: 1,
            kind: "note".to_owned(),
            owner: "u1".to_owned(),
            status: DocStatus::Open,
            dirty: false,
            version: 2,
            persisted_version: 2,
            lease: crate::collab::lease::LeaseBook::new(10_000),
            log,
            clients: 0,
            retired: false,
            shutting_down: false,
            base_len: 0,
            log_mark: 0,
            unsaved_bytes: 0,
        };
        let room = Room {
            item_id: "doc-1".to_owned(),
            project_id: None,
            saving: tokio::sync::Mutex::new(()),
            log_io: tokio::sync::Mutex::new(()),
            writer_db: tokio::sync::Mutex::new(()),
            log_handle,
            inner: tokio::sync::Mutex::new(inner),
            tx: tokio::sync::broadcast::channel(8).0,
        };
        append_log_async(&room, 2, b"already-saved".to_vec())
            .await
            .expect("skip persisted version");
        assert!(
            room.inner
                .lock()
                .await
                .log
                .read_all()
                .expect("read log")
                .is_empty(),
            "already-persisted version must not append to truncated log"
        );
        append_log_async(&room, 3, b"fresh".to_vec())
            .await
            .expect("append newer version");
        assert_eq!(
            room.inner.lock().await.log.read_all().expect("read log"),
            vec![b"fresh".to_vec()]
        );
        drop(room);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
