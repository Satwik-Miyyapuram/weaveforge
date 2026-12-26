#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    missing_docs,
    unused_results,
    clippy::result_large_err
)]

//! Co-editing socket tests (files-first L8): handshake, update log replay after a
//! restart, unshare with a final write-back, grant revocation, periodic saves and restore.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{self, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};
use wf_core::sync::instant::format_instant;
use wf_relay_server::collab::hub::{self, Hub};
use wf_relay_server::collab::links::link_hash;
use wf_relay_server::collab::protocol::{sync_step1, update_frame};
use wf_relay_server::collab::store::{
    DocRow, DocStatus, GrantRow, MemoryStore, NewGrant, NewLinkGrant, SharedDocStore,
};
use wf_relay_server::collab::update_log::log_path;
use wf_relay_server::collab::{
    Authenticator, BoxFut, Clock, CollabConfig, CollabState, Permission, quota, routes, ws,
};
use yrs::updates::decoder::Decode;
use yrs::{Array, Doc, GetString, Map, MapPrelim, ReadTxn, StateVector, Text, Transact, Update};

const OWNER: &str = "owner-1";
const GUEST: &str = "guest-2";
const OWNER_TOKEN: &str = "tok-owner";
const GUEST_TOKEN: &str = "tok-guest";
/// The owner, on a session that expires a minute after `START_MS`.
const EXPIRING_TOKEN: &str = "tok-owner-expiring";
const EXPIRING_AT_MS: i64 = START_MS + 60_000;
/// The owner, on a session that has already expired at `START_MS`.
const EXPIRED_TOKEN: &str = "tok-owner-expired";
const ITEM: &str = "doc-item";
const Q1: &str = "?epoch=1&format=1";
const RECV: Duration = Duration::from_secs(5);
const PERSIST: Duration = Duration::from_millis(50);
/// The idle-socket grant timer for tests that do not exercise it (it never fires in a test).
const GRANT_CHECK_IDLE: Duration = Duration::from_secs(3600);
const LEASE_MS: i64 = 90_000;
const START_MS: i64 = 1_000_000;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// A fresh log directory, removed on drop (best effort).
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_nanos());
        let dir = std::env::temp_dir().join(format!(
            "wf-collab-ws-{name}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create log dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Maps the two test tokens to their users.
struct Tokens(HashMap<String, String>);

impl Authenticator for Tokens {
    fn user_for<'a>(&'a self, token: &'a str) -> BoxFut<'a, Option<String>> {
        Box::pin(async move { self.0.get(token).cloned() })
    }

    fn expires_at_ms(&self, token: &str) -> Option<i64> {
        match token {
            EXPIRING_TOKEN => Some(EXPIRING_AT_MS),
            EXPIRED_TOKEN => Some(START_MS),
            _ => None,
        }
    }
}

/// A clock the test owns: it only moves when the test says so.
struct ManualClock(Arc<AtomicI64>);

impl Clock for ManualClock {
    fn now_ms(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

/// The shared state for a relay over `store`, logging under `dir`.
fn build_state(
    dir: &Path,
    store: Arc<dyn SharedDocStore>,
    persist_every: Duration,
    grant_check_every: Duration,
    now: Arc<AtomicI64>,
) -> Arc<CollabState> {
    Arc::new(CollabState {
        config: CollabConfig {
            log_dir: dir.to_path_buf(),
            persist_every,
            lease_ms: LEASE_MS,
            grant_cache_ms: 0,
            grant_check_every,
        },
        store,
        auth: Arc::new(Tokens(HashMap::from([
            (OWNER_TOKEN.to_owned(), OWNER.to_owned()),
            (GUEST_TOKEN.to_owned(), GUEST.to_owned()),
            (EXPIRING_TOKEN.to_owned(), OWNER.to_owned()),
            (EXPIRED_TOKEN.to_owned(), OWNER.to_owned()),
        ]))),
        clock: Arc::new(ManualClock(now)),
        hub: Hub::new(),
    })
}

/// A running relay on 127.0.0.1 with a random port.
struct Relay {
    state: Arc<CollabState>,
    port: u16,
    server: JoinHandle<()>,
    /// The relay's clock (Unix ms); the test moves it to lapse leases.
    now: Arc<AtomicI64>,
}

impl Relay {
    async fn start(dir: &Path, store: Arc<dyn SharedDocStore>, persist_every: Duration) -> Self {
        Self::start_with(dir, store, persist_every, GRANT_CHECK_IDLE).await
    }

    /// Like `start`, with idle sockets re-reading their grant every `grant_check_every`.
    async fn start_with(
        dir: &Path,
        store: Arc<dyn SharedDocStore>,
        persist_every: Duration,
        grant_check_every: Duration,
    ) -> Self {
        let now = Arc::new(AtomicI64::new(START_MS));
        let state = build_state(dir, store, persist_every, grant_check_every, now.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("local addr").port();
        let app = routes::router(state.clone());
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Self {
            state,
            port,
            server,
            now,
        }
    }

    /// Stops accepting requests, as a crash would; nothing is saved.
    fn stop(self) {
        self.server.abort();
    }

    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }
}

/// Inserts a doc row owned by `OWNER`.
async fn seed(store: &MemoryStore, item: &str, state: Vec<u8>) {
    let row = DocRow {
        item_id: item.to_owned(),
        owner: OWNER.to_owned(),
        kind: "canvas".to_owned(),
        project_id: None,
        workspace_id: None,
        epoch: 1,
        format_version: 1,
        state,
        status: DocStatus::Open,
    };
    store.seed(&row).await.expect("seed doc");
}

/// Gives `GUEST` edit access to `item`; returns the grant id.
async fn grant_edit(store: &MemoryStore, item: &str) -> String {
    let grant = NewGrant {
        owner: OWNER.to_owned(),
        scope: "item".to_owned(),
        target_id: item.to_owned(),
        grantee_user: GUEST.to_owned(),
        permission: Permission::Edit,
        expires_at: None,
    };
    store.create_grant(&grant).await.expect("create grant").id
}

/// A v1 update that inserts `text` into the document's `t` text.
fn text_update(text: &str) -> Vec<u8> {
    let doc = Doc::new();
    let body = doc.get_or_insert_text("t");
    let mut txn = doc.transact_mut();
    body.insert(&mut txn, 0, text);
    txn.encode_state_as_update_v1(&StateVector::default())
}

/// A v1 update that sets `key` to `value` in the `saves` map.
fn map_update(key: &str, value: &str) -> Vec<u8> {
    let doc = Doc::new();
    let saves = doc.get_or_insert_map("saves");
    let mut txn = doc.transact_mut();
    let _ = saves.insert(&mut txn, key, value);
    txn.encode_state_as_update_v1(&StateVector::default())
}

/// The document a saved state decodes to (an empty state is an empty document).
fn decode(state: &[u8]) -> Doc {
    let doc = Doc::new();
    if !state.is_empty() {
        let update = Update::decode_v1(state).expect("decode state");
        doc.transact_mut()
            .apply_update(update)
            .expect("apply state");
    }
    doc
}

/// The `t` text of a saved state.
fn text_of(state: &[u8]) -> String {
    let doc = decode(state);
    let txn = doc.transact();
    txn.get_text("t")
        .map(|text| text.get_string(&txn))
        .unwrap_or_default()
}

/// Whether the `saves` map of a saved state has `key`.
fn map_has(state: &[u8], key: &str) -> bool {
    let doc = decode(state);
    let txn = doc.transact();
    txn.get_map("saves")
        .is_some_and(|saves| saves.get(&txn, key).is_some())
}

/// The `t` text of the open room for `item`, if one is open.
async fn room_text(state: &CollabState, item: &str) -> Option<String> {
    let room = state.hub.get(item)?;
    let inner = room.inner.lock().await;
    let txn = inner.doc.transact();
    txn.get_text("t").map(|text| text.get_string(&txn))
}

/// Polls the open room until its text contains `needle`.
async fn wait_for_room(state: &CollabState, item: &str, needle: &str) {
    for _ in 0..400 {
        if room_text(state, item)
            .await
            .is_some_and(|text| text.contains(needle))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("open room never showed `{needle}`");
}

/// Polls the store (up to 2 s) until the saved text contains `needle`.
async fn wait_for_saved(store: &MemoryStore, item: &str, needle: &str) {
    for _ in 0..200 {
        if store
            .doc(item)
            .is_some_and(|row| text_of(&row.state).contains(needle))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("store never saved `{needle}`");
}

/// Polls the store (up to 2 s) until the doc row is gone.
async fn wait_for_deleted(store: &MemoryStore, item: &str) {
    for _ in 0..200 {
        if store.doc(item).is_none() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("doc row was never deleted");
}

/// Polls (up to 2 s) until the update log for `item` has bytes in it.
async fn wait_for_log(dir: &Path, item: &str) {
    let path = log_path(dir, item).expect("test item id names a log");
    for _ in 0..200 {
        if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > 0) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("update log never written");
}

/// Opens a socket at `path`, with an optional `Sec-WebSocket-Protocol` value.
async fn connect(
    port: u16,
    path: &str,
    protocol: Option<String>,
) -> Result<Ws, tungstenite::Error> {
    let mut request = format!("ws://127.0.0.1:{port}{path}").into_client_request()?;
    if let Some(value) = protocol {
        let _ = request.headers_mut().insert(
            "sec-websocket-protocol",
            HeaderValue::from_str(&value).expect("protocol header"),
        );
    }
    // No frame cap: a whole-document resync can be larger than tungstenite's 16 MiB default.
    let config = tungstenite::protocol::WebSocketConfig::default()
        .max_frame_size(None)
        .max_message_size(None);
    let (ws, _) =
        tokio_tungstenite::connect_async_with_config(request, Some(config), false).await?;
    Ok(ws)
}

/// Joins the socket for `item` as `token`, with the query string `query`.
async fn join(port: u16, item: &str, token: &str, query: &str) -> Result<Ws, tungstenite::Error> {
    connect(
        port,
        &format!("/collab/ws/{item}{query}"),
        Some(format!("wf.v1, {token}")),
    )
    .await
}

/// A JSON API call with a bearer token; returns the status and the JSON body.
async fn http(
    method: reqwest::Method,
    url: &str,
    token: &str,
    body: Option<Value>,
) -> (u16, Value) {
    let client = reqwest::Client::new();
    let mut request = client.request(method, url).bearer_auth(token);
    if let Some(body) = body {
        request = request
            .header("content-type", "application/json")
            .body(body.to_string());
    }
    let response = request.send().await.expect("http call");
    let status = response.status().as_u16();
    let text = response.text().await.expect("http body");
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// Next frame, or `None` if the socket closed. Panics after 5 s of silence.
async fn recv(ws: &mut Ws) -> Option<Message> {
    tokio::time::timeout(RECV, ws.next())
        .await
        .expect("no frame within 5 s")
        .and_then(Result::ok)
}

/// Next text frame (binary frames skipped); `None` if the socket closed.
async fn recv_text(ws: &mut Ws) -> Option<String> {
    loop {
        match recv(ws).await? {
            Message::Text(text) => return Some(text.as_str().to_owned()),
            Message::Close(_) => return None,
            _ => {}
        }
    }
}

/// The next text frame, parsed as JSON.
async fn next_json(ws: &mut Ws) -> Value {
    let text = recv_text(ws).await.expect("a text frame");
    serde_json::from_str(&text).expect("json frame")
}

/// Reads text frames until one has `"type": kind`, and returns it.
async fn expect_json(ws: &mut Ws, kind: &str) -> Value {
    loop {
        let value = next_json(ws).await;
        if value["type"] == kind {
            return value;
        }
    }
}

/// The next binary frame (text frames skipped), as bytes.
async fn next_binary(ws: &mut Ws) -> Vec<u8> {
    loop {
        match recv(ws).await.expect("a frame") {
            Message::Binary(bytes) => return bytes.to_vec(),
            Message::Close(_) => panic!("socket closed before a binary frame"),
            _ => {}
        }
    }
}

/// Reads until the socket closes.
async fn expect_close(ws: &mut Ws) {
    while let Some(message) = recv(ws).await {
        if let Message::Close(_) = message {
            return;
        }
    }
}

async fn send_text(ws: &mut Ws, text: &str) {
    ws.send(Message::Text(text.to_owned().into()))
        .await
        .expect("send text");
}

async fn send_frame(ws: &mut Ws, frame: Vec<u8>) {
    ws.send(Message::Binary(frame.into()))
        .await
        .expect("send frame");
}

/// Asserts a failed handshake was an HTTP `status`.
fn assert_http_status<T>(result: Result<T, tungstenite::Error>, status: u16) {
    match result {
        Err(tungstenite::Error::Http(response)) => {
            assert_eq!(response.status().as_u16(), status);
        }
        Err(other) => panic!("expected HTTP {status}, got {other}"),
        Ok(_) => panic!("expected HTTP {status}, but the socket opened"),
    }
}

#[tokio::test]
async fn ws_handshake_bearer_in_protocol_header() {
    let dir = TempDir::new("handshake");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("seed")).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut ws = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let hello = next_json(&mut ws).await;
    assert_eq!(hello["type"], "hello");
    assert_eq!(hello["epoch"], 1);
    assert_eq!(hello["permission"], "edit");

    let no_token = connect(relay.port, &format!("/collab/ws/{ITEM}{Q1}"), None).await;
    assert_http_status(no_token, 401);
    let unknown = join(relay.port, ITEM, "tok-nobody", Q1).await;
    assert_http_status(unknown, 401);
}

#[tokio::test]
async fn update_log_replayed_after_restart() {
    let dir = TempDir::new("replay");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_frame(&mut owner, update_frame(text_update("hello"))).await;
    wait_for_log(dir.path(), ITEM).await;
    drop(owner);
    relay.stop();

    // A restart: same log dir and store, no save happened before the crash.
    let restarted = build_state(
        dir.path(),
        store.clone(),
        PERSIST,
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    assert_eq!(hub::recover(&restarted).await, 1);
    let row = store.doc(ITEM).expect("doc row");
    assert_eq!(text_of(&row.state), "hello");
}

#[tokio::test]
async fn digest_log_survives_restart() {
    let dir = TempDir::new("digest");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_frame(&mut owner, update_frame(map_update("digest-1", "sent"))).await;
    wait_for_log(dir.path(), ITEM).await;
    drop(owner);
    relay.stop();

    let restarted = build_state(
        dir.path(),
        store.clone(),
        PERSIST,
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    assert_eq!(hub::recover(&restarted).await, 1);
    let row = store.doc(ITEM).expect("doc row");
    assert!(map_has(&row.state, "digest-1"));
}

#[tokio::test]
async fn unshare_waits_for_final_writeback() {
    let dir = TempDir::new("unshare");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("doc")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_text(&mut owner, r#"{"type":"lease.acquire","device":"d1"}"#).await;
    let _granted = expect_json(&mut owner, "lease.granted").await;

    let url = relay.url(&format!("/shared-docs/{ITEM}"));
    let (status, body) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 202);
    assert_eq!(body["status"], "closing");
    assert_eq!(
        store.doc(ITEM).map(|row| row.status),
        Some(DocStatus::Closing)
    );
    let _closing = expect_json(&mut owner, "closing").await;

    send_text(&mut owner, r#"{"type":"lease.final","device":"d1"}"#).await;
    let _closed = expect_json(&mut owner, "closed").await;
    expect_close(&mut owner).await;
    wait_for_deleted(&store, ITEM).await;
}

/// A closing doc whose holder stalls (no `lease.final`) is deleted once the lease lapses: nothing
/// else can finish the unshare, so the sweep must not leave the row closing forever.
#[tokio::test]
async fn closing_doc_with_lapsed_lease_is_swept() {
    let dir = TempDir::new("closing-sweep");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("doc")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;
    // The sweep runs on the persist tick.
    let persist = hub::spawn_persist_loop(relay.state.clone());

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_text(&mut owner, r#"{"type":"lease.acquire","device":"d1"}"#).await;
    let _granted = expect_json(&mut owner, "lease.granted").await;

    let url = relay.url(&format!("/shared-docs/{ITEM}"));
    let (status, _) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 202);
    // The holder stalls. While its lease is live the doc waits for the write-back.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(
        store.doc(ITEM).is_some(),
        "closing doc deleted under a live lease"
    );

    // The lease lapses: the sweep now finishes the unshare.
    relay.now.store(START_MS + LEASE_MS + 1, Ordering::SeqCst);
    wait_for_deleted(&store, ITEM).await;
    persist.abort();
}

#[tokio::test]
async fn unshare_revokes_item_grants() {
    let dir = TempDir::new("unshare-grants");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("doc")).await;
    let _grant_id = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}"));
    let (status, body) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);
    assert_eq!(body["status"], "deleted");

    // A re-share with the same item id must not bring the old grant back.
    seed(&store, ITEM, Vec::new()).await;
    let refused = join(relay.port, ITEM, GUEST_TOKEN, Q1).await;
    assert_http_status(refused, 403);
}

#[tokio::test]
async fn closing_doc_refuses_guests() {
    let dir = TempDir::new("closing-guests");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("doc")).await;
    let _grant_id = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_text(&mut owner, r#"{"type":"lease.acquire","device":"d1"}"#).await;
    let _granted = expect_json(&mut owner, "lease.granted").await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins before unshare");
    let _hello = next_json(&mut guest).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}"));
    let (status, body) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 202);
    assert_eq!(body["status"], "closing");

    // The connected guest is told to re-check, and a new join is refused while closing.
    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "revoked");
    let refused = join(relay.port, ITEM, GUEST_TOKEN, Q1).await;
    assert_http_status(refused, 403);

    send_text(&mut owner, r#"{"type":"lease.final","device":"d1"}"#).await;
    let _closed = expect_json(&mut owner, "closed").await;
    wait_for_deleted(&store, ITEM).await;
}

/// A v1 update that adds a comment thread by `author` with `body` to the `comments` root.
fn comment_update(author: &str, body: &str) -> Vec<u8> {
    let doc = Doc::new();
    let comments = doc.get_or_insert_array("comments");
    let mut txn = doc.transact_mut();
    let thread = comments.push_back(&mut txn, MapPrelim::default());
    let _ = thread.insert(&mut txn, "authorId", author);
    let _ = thread.insert(&mut txn, "body", body);
    txn.encode_state_as_update_v1(&StateVector::default())
}

#[tokio::test]
async fn a_commenter_may_add_comments_but_not_change_the_text() {
    let dir = TempDir::new("commenter");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("note")).await;
    let grant = NewGrant {
        owner: OWNER.to_owned(),
        scope: "item".to_owned(),
        target_id: ITEM.to_owned(),
        grantee_user: GUEST.to_owned(),
        permission: Permission::Comment,
        expires_at: None,
    };
    store.create_grant(&grant).await.expect("create grant");
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let hello = expect_json(&mut guest, "hello").await;
    // Still read only for the text, so older clients keep the editor locked.
    assert_eq!(hello["read_only"], true);

    send_frame(&mut guest, update_frame(text_update("edited"))).await;
    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "read-only");

    // A comment in someone else's name is refused like a text edit.
    send_frame(&mut guest, update_frame(comment_update(OWNER, "forged"))).await;
    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "read-only");

    send_frame(
        &mut guest,
        update_frame(comment_update(GUEST, "looks good")),
    )
    .await;
    let mut doc = Doc::new();
    for _ in 0..100 {
        hub::persist_all(&relay.state).await;
        doc = decode(&store.doc(ITEM).expect("doc row").state);
        if doc.transact().get_array("comments").is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let txn = doc.transact();
    assert_eq!(
        txn.get_text("t").map(|t| t.get_string(&txn)).as_deref(),
        Some("note")
    );
    assert_eq!(txn.get_array("comments").map(|c| c.len(&txn)), Some(1));
}

#[tokio::test]
async fn ws_grant_checked_on_update() {
    let dir = TempDir::new("revoke");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let grant_id = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    send_frame(&mut guest, update_frame(text_update("before"))).await;
    wait_for_room(&relay.state, ITEM, "before").await;

    let url = relay.url(&format!("/grants/{grant_id}"));
    let (status, _) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);

    // The revoke makes every socket in the affected room re-check, so `denied` comes first.
    // (Read before sending: on Windows a reset from the closed socket can drop unread frames.)
    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "revoked");
    // Sent after the revoke: the server must not apply it.
    let _ = guest
        .send(Message::Binary(update_frame(text_update("after")).into()))
        .await;

    hub::persist_all(&relay.state).await;
    let saved = text_of(&store.doc(ITEM).expect("doc row").state);
    assert!(saved.contains("before"), "pre-revoke update was lost");
    assert!(!saved.contains("after"), "post-revoke update was saved");
}

#[tokio::test]
async fn save_at_stale_epoch_is_an_error() {
    let store = MemoryStore::new();
    seed(&store, ITEM, text_update("kept")).await;
    let before = store.doc(ITEM).expect("doc row").state;

    let stale = store.save_state(ITEM, 2, &text_update("stale")).await;
    assert!(stale.is_err(), "a stale-epoch save reported success");
    let missing = store.save_state("no-such-item", 1, &text_update("x")).await;
    assert!(missing.is_err(), "a save to a missing row reported success");
    assert_eq!(store.doc(ITEM).expect("doc row").state, before);
}

/// A room opened from a row read before a restore saves at the old epoch, which can never land.
/// The save must retire it (rejoin at the new epoch, log gone) instead of failing forever.
#[tokio::test]
async fn room_opened_at_a_stale_epoch_is_retired_on_save() {
    let dir = TempDir::new("stale-open");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, text_update("v1")).await;
    let state = build_state(
        dir.path(),
        mem.clone(),
        Duration::from_secs(3600),
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    let old_row = mem.load(ITEM).await.expect("load").expect("row");
    let new_epoch = hub::restore(&state, ITEM, "canvas", &text_update("restored"))
        .await
        .expect("restore");
    let room = hub::open_room(&state, old_row).await.expect("open room");
    let mut rx = room.tx.subscribe();
    {
        let mut inner = room.inner.lock().await;
        inner.log.append(&map_update("lost", "x")).expect("append");
        inner.dirty = true;
    }

    hub::persist_all(&state).await;

    assert!(
        state.hub.get(ITEM).is_none(),
        "the stale room is still open"
    );
    match rx.try_recv() {
        Ok(hub::Event::Close(text)) => {
            let value: Value = serde_json::from_str(&text).expect("json");
            assert_eq!(value["type"], "rejoin");
            assert_eq!(value["epoch"], new_epoch);
        }
        other => panic!("clients were not told to rejoin: {other:?}"),
    }
    let log = log_path(dir.path(), ITEM).expect("log path");
    let logged = std::fs::metadata(&log).map_or(0, |meta| meta.len());
    assert_eq!(logged, 0, "the stale room's log was kept");
}

/// A log that a restore could not empty is marked stale: the next room for the item must cut it
/// before replay, so the old edits never land on the restored doc.
#[tokio::test]
async fn a_stale_log_is_not_replayed_onto_the_restored_doc() {
    let dir = TempDir::new("stale-log");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, text_update("v1")).await;
    let state = build_state(
        dir.path(),
        mem.clone(),
        Duration::from_secs(3600),
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    let row = mem.load(ITEM).await.expect("load").expect("row");
    let room = hub::open_room(&state, row).await.expect("open room");
    apply_and_log(&room, &map_update("old", "edit")).await;
    let _ = state.hub.remove(ITEM);
    drop(room);
    let _ = mem
        .replace_state(ITEM, "canvas", &text_update("restored"))
        .await
        .expect("replace");
    state.hub.mark_stale_log(ITEM);

    let row = mem.load(ITEM).await.expect("load").expect("row");
    let room = hub::open_room(&state, row).await.expect("reopen room");

    let inner = room.inner.lock().await;
    let full = inner
        .doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    assert!(!map_has(&full, "old"), "the old log was replayed");
    assert_eq!(text_of(&full), "restored");
    assert!(!inner.dirty, "nothing was replayed, so nothing is unsaved");
    assert_eq!(inner.log.byte_len().expect("log len"), 0);
    drop(inner);
    assert!(
        !state.hub.take_stale_log(ITEM),
        "the stale mark outlived the cut"
    );
}

/// Appends `value` as a lib0 varuint.
fn varuint(mut value: usize, out: &mut Vec<u8>) {
    loop {
        let byte = u8::try_from(value & 0x7f).expect("seven bits fit a byte");
        value >>= 7;
        if value == 0 {
            out.push(byte);
            return;
        }
        out.push(byte | 0x80);
    }
}

/// A y-protocols awareness frame whose one client state is about `json_len` bytes.
fn awareness_frame(json_len: usize) -> Vec<u8> {
    let state = format!("{{\"pad\":\"{}\"}}", "a".repeat(json_len));
    let mut body = Vec::new();
    varuint(1, &mut body);
    varuint(7, &mut body);
    varuint(1, &mut body);
    varuint(state.len(), &mut body);
    body.extend_from_slice(state.as_bytes());
    let mut frame = vec![1u8];
    varuint(body.len(), &mut frame);
    frame.extend(body);
    frame
}

/// Awareness query: a one-byte presence frame that the server relays as-is.
const AWARENESS_QUERY: &[u8] = &[3];

#[tokio::test]
async fn oversized_awareness_is_not_relayed() {
    let dir = TempDir::new("awareness-size");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;

    let oversized = awareness_frame(70_000);
    // classify() ignores undecodable frames, so without this check the test could pass even with
    // no size cap. The frame must parse as a real awareness message for the cap to be what drops it.
    assert!(
        matches!(
            <yrs::sync::Message as yrs::updates::decoder::Decode>::decode_v1(&oversized),
            Ok(yrs::sync::Message::Awareness(_))
        ),
        "test frame is not a decodable awareness message"
    );
    send_frame(&mut guest, oversized).await;
    send_frame(&mut guest, AWARENESS_QUERY.to_vec()).await;

    // Frames arrive in order, so the first binary frame the owner sees must be the small one.
    let first = next_binary(&mut owner).await;
    assert_eq!(
        first, AWARENESS_QUERY,
        "an oversized awareness frame was relayed"
    );
}

#[tokio::test]
async fn awareness_flood_is_rate_limited() {
    let dir = TempDir::new("awareness-rate");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;

    for _ in 0..300 {
        send_frame(&mut guest, AWARENESS_QUERY.to_vec()).await;
    }
    // Quiet period: count every frame the owner receives. A one-second window can split the
    // burst in two on a slow machine, so the bound is two windows' worth, not one.
    let mut relayed = 0;
    while let Ok(Some(Ok(message))) =
        tokio::time::timeout(Duration::from_millis(500), owner.next()).await
    {
        if matches!(message, Message::Binary(_)) {
            relayed += 1;
        }
    }
    assert!(relayed > 0, "no awareness frame was relayed");
    assert!(
        relayed <= 200,
        "relayed {relayed} of 300 awareness frames from one client"
    );
}

/// Counts the SyncStep2 replies `ws` gets until it goes quiet; panics if the socket closes.
async fn count_step2_replies(ws: &mut Ws) -> usize {
    let mut replies = 0;
    loop {
        match tokio::time::timeout(Duration::from_millis(500), ws.next()).await {
            Err(_) => return replies,
            Ok(Some(Ok(Message::Binary(frame)))) => {
                if frame.get(..2) == Some(&[0, 1][..]) {
                    replies += 1;
                }
            }
            Ok(Some(Ok(Message::Close(_))) | None | Some(Err(_))) => {
                panic!("the socket closed during a SyncStep1 flood")
            }
            Ok(Some(Ok(_))) => {}
        }
    }
}

#[tokio::test]
async fn sync_step1_flood_is_rate_limited() {
    let dir = TempDir::new("step1-rate");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    let step1 = sync_step1(&StateVector::default());

    // The relay clock stands still, so only the burst is answered.
    for _ in 0..100 {
        send_frame(&mut owner, step1.clone()).await;
    }
    assert_eq!(count_step2_replies(&mut owner).await, 3);

    // One second later one more token has come back, and the socket is still up.
    relay.now.fetch_add(1_000, Ordering::SeqCst);
    for _ in 0..5 {
        send_frame(&mut owner, step1.clone()).await;
    }
    assert_eq!(count_step2_replies(&mut owner).await, 1);
}

#[tokio::test]
async fn deferred_sync_step1_is_sent_once_the_budget_allows() {
    let dir = TempDir::new("step1-deferred");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    let step1 = sync_step1(&StateVector::default());

    // Burst of three is answered at once; the fourth is over budget and deferred.
    for _ in 0..4 {
        send_frame(&mut owner, step1.clone()).await;
    }
    assert_eq!(count_step2_replies(&mut owner).await, 3);

    // The clock gives one token back. The client sends nothing more, so the reply to the
    // deferred SyncStep1 must come from the retry tick alone.
    relay.now.fetch_add(1_000, Ordering::SeqCst);
    assert_eq!(count_step2_replies(&mut owner).await, 1);
}

#[tokio::test]
async fn deferred_sync_step1_is_not_sent_after_a_silent_revoke() {
    let dir = TempDir::new("step1-revoked");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;
    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    let step1 = sync_step1(&StateVector::default());
    for _ in 0..4 {
        send_frame(&mut guest, step1.clone()).await;
    }
    assert_eq!(count_step2_replies(&mut guest).await, 3);
    store
        .revoke_item_grants(ITEM)
        .await
        .expect("revoke the item grants");
    relay.now.fetch_add(1_000, Ordering::SeqCst);
    let mut denied = false;
    let mut replies = 0;
    loop {
        match tokio::time::timeout(Duration::from_millis(500), guest.next()).await {
            Err(_) | Ok(None) | Ok(Some(Ok(Message::Close(_)))) | Ok(Some(Err(_))) => break,
            Ok(Some(Ok(Message::Text(text)))) => denied |= text.as_str().contains("denied"),
            Ok(Some(Ok(Message::Binary(frame)))) => {
                replies += usize::from(frame.get(..2) == Some(&[0, 1][..]));
            }
            Ok(Some(Ok(_))) => {}
        }
    }
    assert!(denied, "a revoked guest must be told it was denied");
    assert_eq!(
        replies, 0,
        "a revoked guest must not get the held-back reply"
    );
}

#[tokio::test]
async fn lagged_client_rechecks_after_revoke() {
    let dir = TempDir::new("lagged");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let grant_id = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;

    // The guest does not read while the owner floods the room. The guest's receiver lags
    // past the broadcast capacity, and the revoke's Recheck event is dropped with the lag.
    let big = "x".repeat(64 * 1024);
    for i in 0..200 {
        send_frame(&mut owner, update_frame(map_update(&format!("a{i}"), &big))).await;
    }
    let url = relay.url(&format!("/grants/{grant_id}"));
    let (status, _) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);
    // 450 updates in all: still past the broadcast capacity, and inside the owner's update
    // budget (`ws::UPDATE_BURST`), so the owner is not closed as rate-limited mid-flood.
    for i in 0..250 {
        send_frame(&mut owner, update_frame(map_update(&format!("b{i}"), &big))).await;
    }

    // Once the guest reads again it must be told it was denied, not keep receiving updates.
    loop {
        match recv(&mut guest).await {
            Some(Message::Text(text)) => {
                let value: Value = serde_json::from_str(text.as_str()).expect("json frame");
                if value["type"] == "denied" {
                    assert_eq!(value["reason"], "revoked");
                    return;
                }
            }
            Some(_) => {}
            None => panic!("guest socket closed without a denied frame"),
        }
    }
}

/// The update inside a y-sync SyncStep2 or Update frame; `None` for any other frame.
fn sync_payload(frame: &[u8]) -> Option<&[u8]> {
    let (&first, rest) = frame.split_first()?;
    let (&kind, mut rest) = rest.split_first()?;
    if first != 0 || (kind != 1 && kind != 2) {
        return None;
    }
    let (mut len, mut shift) = (0usize, 0u32);
    loop {
        let (&byte, tail) = rest.split_first()?;
        rest = tail;
        len |= usize::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            break;
        }
        shift += 7;
    }
    rest.get(..len)
}

#[tokio::test]
async fn lagged_client_gets_the_whole_doc() {
    let dir = TempDir::new("lagged-resync");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;

    // The guest does not read while the owner floods the room, so its receiver lags past the
    // broadcast capacity and the room drops updates it never sent to the guest.
    let big = "x".repeat(64 * 1024);
    let count = 400;
    for i in 0..count {
        send_frame(&mut owner, update_frame(map_update(&format!("a{i}"), &big))).await;
    }
    send_frame(&mut owner, update_frame(map_update("end", "y"))).await;

    // Once the guest reads again, what it receives must add up to every update. A second lag
    // inside one resync window holds its resync back to the retry tick, so "end" can arrive
    // first: keep reading until nothing is missing. The held-back resync waits for a token,
    // and the relay's clock stands still, so on silence move it on by one token.
    let doc = Doc::new();
    let saves = doc.get_or_insert_map("saves");
    let mut silences = 0;
    loop {
        let frame =
            match tokio::time::timeout(Duration::from_millis(500), next_binary(&mut guest)).await {
                Ok(frame) => frame,
                Err(_) => {
                    silences += 1;
                    assert!(silences < 10, "the guest never got the whole doc");
                    let _ = relay.now.fetch_add(1_000, Ordering::SeqCst);
                    continue;
                }
            };
        let Some(payload) = sync_payload(&frame) else {
            continue;
        };
        let update = Update::decode_v1(payload).expect("decode update");
        doc.transact_mut()
            .apply_update(update)
            .expect("apply update");
        let txn = doc.transact();
        if saves.get(&txn, "end").is_some() {
            let missing = (0..count)
                .filter(|i| saves.get(&txn, &format!("a{i}")).is_none())
                .count();
            if missing == 0 {
                return;
            }
        }
    }
}

#[tokio::test]
async fn persist_every_2s() {
    let production = CollabConfig::production(PathBuf::from("unused"));
    assert_eq!(production.persist_every, Duration::from_secs(2));

    let dir = TempDir::new("persist");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;
    let persist = hub::spawn_persist_loop(relay.state.clone());

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_frame(&mut owner, update_frame(text_update("one"))).await;
    wait_for_saved(&store, ITEM, "one").await;
    assert!(store.saves() >= 1);

    // The socket must still be open after a save: a second update is applied and saved.
    send_frame(&mut owner, update_frame(text_update("two"))).await;
    wait_for_saved(&store, ITEM, "two").await;
    persist.abort();
}

#[tokio::test]
async fn shared_state_post_requires_owner() {
    let dir = TempDir::new("restore-auth");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}/state"));
    let body = json!({"kind": "feed", "encoding": "json", "state": {"n": 1}});
    let (guest_status, _) =
        http(reqwest::Method::POST, &url, GUEST_TOKEN, Some(body.clone())).await;
    assert_eq!(guest_status, 403);

    let (owner_status, reply) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(owner_status, 200);
    assert_eq!(reply["epoch"], 2);
}

#[tokio::test]
async fn restore_feed_stores_json_state() {
    let dir = TempDir::new("restore-feed");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}/state"));
    let body = json!({"kind": "feed", "encoding": "json", "state": {"n": 1}});
    let (status, reply) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(status, 200);
    assert_eq!(reply["epoch"], 2);

    let row = store.load(ITEM).await.expect("load").expect("row");
    assert_eq!(
        row.state,
        serde_json::to_vec(&json!({"n": 1})).expect("json")
    );
}

#[tokio::test]
async fn feed_state_reads_for_owner_and_grantees_only() {
    let dir = TempDir::new("read-feed");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}/state"));
    let body = json!({"kind": "feed", "encoding": "json", "state": {"n": 1}});
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(status, 200);

    let (status, reply) = http(reqwest::Method::GET, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);
    assert_eq!(reply, json!({"state": {"n": 1}, "epoch": 2}));

    // Nobody else reads it until the owner grants them.
    let (status, _) = http(reqwest::Method::GET, &url, GUEST_TOKEN, None).await;
    assert_eq!(status, 403);
    let _grant = grant_edit(&store, ITEM).await;
    let (status, reply) = http(reqwest::Method::GET, &url, GUEST_TOKEN, None).await;
    assert_eq!(status, 200);
    assert_eq!(reply["state"], json!({"n": 1}));
}

#[tokio::test]
async fn state_read_refuses_live_documents_and_missing_ones() {
    let dir = TempDir::new("read-kinds");
    let store = Arc::new(MemoryStore::new());
    // `seed` makes a canvas: a Yjs document is read over the socket, not here.
    seed(&store, ITEM, text_update("x")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}/state"));
    let (status, _) = http(reqwest::Method::GET, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 409);
    let missing = relay.url("/shared-docs/no-such-doc/state");
    let (status, _) = http(reqwest::Method::GET, &missing, OWNER_TOKEN, None).await;
    assert_eq!(status, 404);
    let (status, _) = http(reqwest::Method::GET, &url, "tok-nobody", None).await;
    assert_eq!(status, 401);
}

#[tokio::test]
async fn restore_rejects_encoding_that_does_not_match_kind() {
    let dir = TempDir::new("restore-kind");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}/state"));
    // A canvas is a Yjs document: JSON is not a valid restore for it.
    let json_canvas = json!({"kind": "canvas", "encoding": "json", "state": {"n": 1}});
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(json_canvas)).await;
    assert_eq!(status, 400);
    // A feed is JSON: a Yjs state is not a valid restore for it.
    let yjs_feed = json!({
        "kind": "feed",
        "encoding": "yjs-state",
        "state": STANDARD.encode(text_update("x")),
    });
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(yjs_feed)).await;
    assert_eq!(status, 400);

    let row = store.load(ITEM).await.expect("load").expect("row");
    assert_eq!(row.epoch, 1);
    assert!(row.state.is_empty());
}

#[tokio::test]
async fn epoch_bumped_after_restore() {
    let dir = TempDir::new("epoch");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("v1")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let hello = next_json(&mut owner).await;
    assert_eq!(hello["epoch"], 1);

    let encoded = STANDARD.encode(text_update("restored"));
    let url = relay.url(&format!("/shared-docs/{ITEM}/state"));
    let body = json!({"kind": "canvas", "encoding": "yjs-state", "state": encoded});
    let (status, reply) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(status, 200);
    assert_eq!(reply["epoch"], 2);

    let rejoin = expect_json(&mut owner, "rejoin").await;
    assert_eq!(rejoin["epoch"], 2);
    expect_close(&mut owner).await;

    // A client still on epoch 1 is told to rejoin at 2.
    let mut stale = join(relay.port, ITEM, OWNER_TOKEN, "?epoch=1&format=1")
        .await
        .expect("stale client connects");
    let stale_reply = next_json(&mut stale).await;
    assert_eq!(stale_reply["type"], "rejoin");
    assert_eq!(stale_reply["epoch"], 2);

    let mut fresh = join(relay.port, ITEM, OWNER_TOKEN, "?epoch=2&format=1")
        .await
        .expect("fresh client connects");
    let fresh_hello = next_json(&mut fresh).await;
    assert_eq!(fresh_hello["type"], "hello");
    assert_eq!(fresh_hello["epoch"], 2);
}

/// Delegates to a `MemoryStore`; `access` fails while `fail` is set, `set_writer` while `fail_writer` is.
struct AccessFails {
    inner: Arc<MemoryStore>,
    fail: AtomicBool,
    fail_writer: AtomicBool,
}

impl SharedDocStore for AccessFails {
    fn load<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<Option<DocRow>, String>> {
        self.inner.load(item_id)
    }
    fn seed<'a>(&'a self, row: &'a DocRow) -> BoxFut<'a, Result<(), String>> {
        self.inner.seed(row)
    }
    fn save_state<'a>(
        &'a self,
        item_id: &'a str,
        epoch: i64,
        state: &'a [u8],
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.save_state(item_id, epoch, state)
    }
    fn replace_state<'a>(
        &'a self,
        item_id: &'a str,
        kind: &'a str,
        state: &'a [u8],
    ) -> BoxFut<'a, Result<i64, String>> {
        self.inner.replace_state(item_id, kind, state)
    }
    fn set_status<'a>(
        &'a self,
        item_id: &'a str,
        status: DocStatus,
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.set_status(item_id, status)
    }
    fn set_writer<'a>(
        &'a self,
        item_id: &'a str,
        device: Option<&'a str>,
        until_ms: Option<i64>,
    ) -> BoxFut<'a, Result<(), String>> {
        Box::pin(async move {
            if self.fail_writer.load(Ordering::SeqCst) {
                return Err("writer store down".to_owned());
            }
            self.inner.set_writer(item_id, device, until_ms).await
        })
    }
    fn delete<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<(), String>> {
        self.inner.delete(item_id)
    }
    fn access<'a>(
        &'a self,
        item_id: &'a str,
        user: &'a str,
    ) -> BoxFut<'a, Result<Option<Permission>, String>> {
        Box::pin(async move {
            if self.fail.load(Ordering::SeqCst) {
                return Err("access store down".to_owned());
            }
            self.inner.access(item_id, user).await
        })
    }
    fn create_grant<'a>(&'a self, grant: &'a NewGrant) -> BoxFut<'a, Result<GrantRow, String>> {
        self.inner.create_grant(grant)
    }
    fn create_link_grant<'a>(
        &'a self,
        grant: &'a NewLinkGrant,
    ) -> BoxFut<'a, Result<GrantRow, String>> {
        self.inner.create_link_grant(grant)
    }
    fn find_link_grant<'a>(
        &'a self,
        link_hash: &'a str,
    ) -> BoxFut<'a, Result<Option<GrantRow>, String>> {
        self.inner.find_link_grant(link_hash)
    }
    fn list_grants<'a>(
        &'a self,
        owner: &'a str,
        target_id: Option<&'a str>,
    ) -> BoxFut<'a, Result<Vec<GrantRow>, String>> {
        self.inner.list_grants(owner, target_id)
    }
    fn list_received_grants<'a>(
        &'a self,
        grantee: &'a str,
    ) -> BoxFut<'a, Result<Vec<GrantRow>, String>> {
        self.inner.list_received_grants(grantee)
    }
    fn profile_names<'a>(
        &'a self,
        users: &'a [String],
    ) -> BoxFut<'a, Result<std::collections::HashMap<String, String>, String>> {
        self.inner.profile_names(users)
    }
    fn revoke_grant<'a>(
        &'a self,
        owner: &'a str,
        id: &'a str,
    ) -> BoxFut<'a, Result<Option<String>, String>> {
        self.inner.revoke_grant(owner, id)
    }
    fn revoke_item_grants<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<(), String>> {
        self.inner.revoke_item_grants(item_id)
    }
}

/// Delegates to a `MemoryStore`; `save_state` announces itself on `entered` and waits for `release`.
struct GatedSave {
    inner: Arc<MemoryStore>,
    entered: Arc<tokio::sync::Notify>,
    release: Arc<tokio::sync::Notify>,
}

impl SharedDocStore for GatedSave {
    fn load<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<Option<DocRow>, String>> {
        self.inner.load(item_id)
    }
    fn seed<'a>(&'a self, row: &'a DocRow) -> BoxFut<'a, Result<(), String>> {
        self.inner.seed(row)
    }
    fn save_state<'a>(
        &'a self,
        item_id: &'a str,
        epoch: i64,
        state: &'a [u8],
    ) -> BoxFut<'a, Result<(), String>> {
        Box::pin(async move {
            self.entered.notify_one();
            self.release.notified().await;
            self.inner.save_state(item_id, epoch, state).await
        })
    }
    fn replace_state<'a>(
        &'a self,
        item_id: &'a str,
        kind: &'a str,
        state: &'a [u8],
    ) -> BoxFut<'a, Result<i64, String>> {
        self.inner.replace_state(item_id, kind, state)
    }
    fn set_status<'a>(
        &'a self,
        item_id: &'a str,
        status: DocStatus,
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.set_status(item_id, status)
    }
    fn set_writer<'a>(
        &'a self,
        item_id: &'a str,
        device: Option<&'a str>,
        until_ms: Option<i64>,
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.set_writer(item_id, device, until_ms)
    }
    fn delete<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<(), String>> {
        self.inner.delete(item_id)
    }
    fn access<'a>(
        &'a self,
        item_id: &'a str,
        user: &'a str,
    ) -> BoxFut<'a, Result<Option<Permission>, String>> {
        self.inner.access(item_id, user)
    }
    fn create_grant<'a>(&'a self, grant: &'a NewGrant) -> BoxFut<'a, Result<GrantRow, String>> {
        self.inner.create_grant(grant)
    }
    fn create_link_grant<'a>(
        &'a self,
        grant: &'a NewLinkGrant,
    ) -> BoxFut<'a, Result<GrantRow, String>> {
        self.inner.create_link_grant(grant)
    }
    fn find_link_grant<'a>(
        &'a self,
        link_hash: &'a str,
    ) -> BoxFut<'a, Result<Option<GrantRow>, String>> {
        self.inner.find_link_grant(link_hash)
    }
    fn list_grants<'a>(
        &'a self,
        owner: &'a str,
        target_id: Option<&'a str>,
    ) -> BoxFut<'a, Result<Vec<GrantRow>, String>> {
        self.inner.list_grants(owner, target_id)
    }
    fn list_received_grants<'a>(
        &'a self,
        grantee: &'a str,
    ) -> BoxFut<'a, Result<Vec<GrantRow>, String>> {
        self.inner.list_received_grants(grantee)
    }
    fn profile_names<'a>(
        &'a self,
        users: &'a [String],
    ) -> BoxFut<'a, Result<std::collections::HashMap<String, String>, String>> {
        self.inner.profile_names(users)
    }
    fn revoke_grant<'a>(
        &'a self,
        owner: &'a str,
        id: &'a str,
    ) -> BoxFut<'a, Result<Option<String>, String>> {
        self.inner.revoke_grant(owner, id)
    }
    fn revoke_item_grants<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<(), String>> {
        self.inner.revoke_item_grants(item_id)
    }
}

/// The room lock is free while a save is in flight, so clients keep sending updates during a slow
/// store write (the save only holds the lock to snapshot the doc).
#[tokio::test]
async fn room_lock_is_free_while_a_save_is_in_flight() {
    let dir = TempDir::new("save-gap");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, Vec::new()).await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let store = Arc::new(GatedSave {
        inner: mem.clone(),
        entered: entered.clone(),
        release: release.clone(),
    });
    let state = build_state(
        dir.path(),
        store,
        Duration::from_secs(3600),
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    let row = mem.load(ITEM).await.expect("load").expect("row");
    let room = hub::open_room(&state, row).await.expect("open room");
    room.inner.lock().await.dirty = true;
    let saver = {
        let state = state.clone();
        let room = room.clone();
        tokio::spawn(async move { hub::persist_room(&state, &room).await })
    };
    tokio::time::timeout(RECV, entered.notified())
        .await
        .expect("save started");
    // The guard is dropped inside this statement: the save needs the lock to finish.
    let acquired = tokio::time::timeout(RECV, room.inner.lock()).await.is_ok();
    release.notify_one();
    saver.await.expect("saver joins").expect("persist succeeds");
    assert!(acquired, "room lock was held across the store save");
}

/// Updates that keep arriving during every save must not grow the log without bound: once the
/// log outgrows the saved state, it is rewritten as one record holding the whole document.
#[tokio::test]
async fn a_busy_room_compacts_its_log_after_a_save() {
    let dir = TempDir::new("compact");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, Vec::new()).await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let store = Arc::new(GatedSave {
        inner: mem.clone(),
        entered: entered.clone(),
        release: release.clone(),
    });
    let state = build_state(
        dir.path(),
        store,
        Duration::from_secs(3600),
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    let row = mem.load(ITEM).await.expect("load").expect("row");
    let room = hub::open_room(&state, row).await.expect("open room");
    room.inner.lock().await.dirty = true;
    let saver = {
        let state = state.clone();
        let room = room.clone();
        tokio::spawn(async move { hub::persist_room(&state, &room).await })
    };
    tokio::time::timeout(RECV, entered.notified())
        .await
        .expect("save started");
    {
        // Updates land while the (empty) snapshot is being written.
        let mut inner = room.inner.lock().await;
        for _ in 0..20 {
            let update = text_update("hello");
            let decoded = Update::decode_v1(&update).expect("decode");
            inner
                .doc
                .transact_mut()
                .apply_update(decoded)
                .expect("apply");
            inner.log.append(&update).expect("append");
            inner.version = inner.version.wrapping_add(1);
        }
    }
    release.notify_one();
    saver.await.expect("saver joins").expect("persist succeeds");
    let inner = room.inner.lock().await;
    let records = inner.log.read_all().expect("read log");
    assert_eq!(records.len(), 1, "log was not compacted");
    let full = inner
        .doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    assert_eq!(text_of(&records[0]), text_of(&full));
    assert!(inner.dirty, "the unsaved updates must still be saved later");
    // The log alone now holds the doc, so the size cap counts only the log.
    assert_eq!(inner.base_len, 0);
    assert_eq!(inner.log_mark, 0);
}

/// Applies `update` to the room's doc and log, as an accepted client update does.
async fn apply_and_log(room: &hub::Room, update: &[u8]) {
    let mut inner = room.inner.lock().await;
    let decoded = Update::decode_v1(update).expect("decode");
    inner
        .doc
        .transact_mut()
        .apply_update(decoded)
        .expect("apply");
    inner.log.append(update).expect("append");
    inner.version = inner.version.wrapping_add(1);
    inner.dirty = true;
}

/// A save during edits records how much of the log its snapshot already holds, so the size cap
/// counts saved state plus only the log bytes written after the snapshot.
#[tokio::test]
async fn a_busy_save_marks_the_log_bytes_it_already_holds() {
    let dir = TempDir::new("log-mark");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, text_update(&"x".repeat(4096))).await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let store = Arc::new(GatedSave {
        inner: mem.clone(),
        entered: entered.clone(),
        release: release.clone(),
    });
    let state = build_state(
        dir.path(),
        store,
        Duration::from_secs(3600),
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    let row = mem.load(ITEM).await.expect("load").expect("row");
    let room = hub::open_room(&state, row).await.expect("open room");
    apply_and_log(&room, &text_update("a")).await;
    let mark = room.inner.lock().await.log.byte_len().expect("log length");
    let saver = {
        let state = state.clone();
        let room = room.clone();
        tokio::spawn(async move { hub::persist_room(&state, &room).await })
    };
    tokio::time::timeout(RECV, entered.notified())
        .await
        .expect("save started");
    apply_and_log(&room, &text_update("b")).await;
    release.notify_one();
    saver.await.expect("saver joins").expect("persist succeeds");
    let inner = room.inner.lock().await;
    let records = inner.log.read_all().expect("read log");
    assert_eq!(
        records.len(),
        2,
        "a log under twice the saved state is left as is"
    );
    assert_eq!(inner.log_mark, mark);
    assert!(
        inner.base_len > 4096,
        "base_len is the saved state's length"
    );
}

/// A restore that retires the room during a save hands its log file to the new room: the
/// finishing save must not empty it.
#[tokio::test]
async fn a_save_that_finishes_after_retirement_keeps_the_log() {
    let dir = TempDir::new("retired-save");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, Vec::new()).await;
    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let store = Arc::new(GatedSave {
        inner: mem.clone(),
        entered: entered.clone(),
        release: release.clone(),
    });
    let state = build_state(
        dir.path(),
        store,
        Duration::from_secs(3600),
        GRANT_CHECK_IDLE,
        Arc::new(AtomicI64::new(START_MS)),
    );
    let row = mem.load(ITEM).await.expect("load").expect("row");
    let room = hub::open_room(&state, row).await.expect("open room");
    room.inner.lock().await.dirty = true;
    let saver = {
        let state = state.clone();
        let room = room.clone();
        tokio::spawn(async move { hub::persist_room(&state, &room).await })
    };
    tokio::time::timeout(RECV, entered.notified())
        .await
        .expect("save started");
    {
        // Stands in for the restore: the room retires and the next room logs an update.
        let mut inner = room.inner.lock().await;
        inner.retired = true;
        inner.log.append(&text_update("next")).expect("append");
    }
    release.notify_one();
    saver.await.expect("saver joins").expect("persist succeeds");
    let records = room.inner.lock().await.log.read_all().expect("read log");
    assert_eq!(records.len(), 1, "the new room's log was emptied");
}

/// Delegates to a `MemoryStore`; while `gate` is set, `access` announces itself on `entered`
/// and waits for `release`.
struct GatedAccess {
    inner: Arc<MemoryStore>,
    gate: AtomicBool,
    entered: tokio::sync::Notify,
    release: tokio::sync::Notify,
}

impl SharedDocStore for GatedAccess {
    fn load<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<Option<DocRow>, String>> {
        self.inner.load(item_id)
    }
    fn seed<'a>(&'a self, row: &'a DocRow) -> BoxFut<'a, Result<(), String>> {
        self.inner.seed(row)
    }
    fn save_state<'a>(
        &'a self,
        item_id: &'a str,
        epoch: i64,
        state: &'a [u8],
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.save_state(item_id, epoch, state)
    }
    fn replace_state<'a>(
        &'a self,
        item_id: &'a str,
        kind: &'a str,
        state: &'a [u8],
    ) -> BoxFut<'a, Result<i64, String>> {
        self.inner.replace_state(item_id, kind, state)
    }
    fn set_status<'a>(
        &'a self,
        item_id: &'a str,
        status: DocStatus,
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.set_status(item_id, status)
    }
    fn set_writer<'a>(
        &'a self,
        item_id: &'a str,
        device: Option<&'a str>,
        until_ms: Option<i64>,
    ) -> BoxFut<'a, Result<(), String>> {
        self.inner.set_writer(item_id, device, until_ms)
    }
    fn delete<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<(), String>> {
        self.inner.delete(item_id)
    }
    fn access<'a>(
        &'a self,
        item_id: &'a str,
        user: &'a str,
    ) -> BoxFut<'a, Result<Option<Permission>, String>> {
        Box::pin(async move {
            if self.gate.load(Ordering::SeqCst) {
                self.entered.notify_one();
                self.release.notified().await;
            }
            self.inner.access(item_id, user).await
        })
    }
    fn create_grant<'a>(&'a self, grant: &'a NewGrant) -> BoxFut<'a, Result<GrantRow, String>> {
        self.inner.create_grant(grant)
    }
    fn create_link_grant<'a>(
        &'a self,
        grant: &'a NewLinkGrant,
    ) -> BoxFut<'a, Result<GrantRow, String>> {
        self.inner.create_link_grant(grant)
    }
    fn find_link_grant<'a>(
        &'a self,
        link_hash: &'a str,
    ) -> BoxFut<'a, Result<Option<GrantRow>, String>> {
        self.inner.find_link_grant(link_hash)
    }
    fn list_grants<'a>(
        &'a self,
        owner: &'a str,
        target_id: Option<&'a str>,
    ) -> BoxFut<'a, Result<Vec<GrantRow>, String>> {
        self.inner.list_grants(owner, target_id)
    }
    fn list_received_grants<'a>(
        &'a self,
        grantee: &'a str,
    ) -> BoxFut<'a, Result<Vec<GrantRow>, String>> {
        self.inner.list_received_grants(grantee)
    }
    fn profile_names<'a>(
        &'a self,
        users: &'a [String],
    ) -> BoxFut<'a, Result<std::collections::HashMap<String, String>, String>> {
        self.inner.profile_names(users)
    }
    fn revoke_grant<'a>(
        &'a self,
        owner: &'a str,
        id: &'a str,
    ) -> BoxFut<'a, Result<Option<String>, String>> {
        self.inner.revoke_grant(owner, id)
    }
    fn revoke_item_grants<'a>(&'a self, item_id: &'a str) -> BoxFut<'a, Result<(), String>> {
        self.inner.revoke_item_grants(item_id)
    }
}

/// An update whose grant check is still running when the owner restores must not reach the
/// restored doc: not through the old room, and not through the shared log file.
#[tokio::test]
async fn update_racing_a_restore_is_refused() {
    let dir = TempDir::new("restore-race");
    let mem = Arc::new(MemoryStore::new());
    seed(&mem, ITEM, text_update("v1")).await;
    let store = Arc::new(GatedAccess {
        inner: mem.clone(),
        gate: AtomicBool::new(false),
        entered: tokio::sync::Notify::new(),
        release: tokio::sync::Notify::new(),
    });
    let relay = Relay::start(dir.path(), store.clone(), Duration::from_secs(3600)).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;

    // The update passes the room check, then waits in its grant check while the restore runs.
    store.gate.store(true, Ordering::SeqCst);
    send_frame(&mut owner, update_frame(map_update("late", "x"))).await;
    tokio::time::timeout(RECV, store.entered.notified())
        .await
        .expect("grant check started");
    store.gate.store(false, Ordering::SeqCst);
    let restored = text_update("restored");
    let epoch = hub::restore(&relay.state, ITEM, "canvas", &restored)
        .await
        .expect("restore");
    assert_eq!(epoch, 2);
    store.release.notify_one();

    let mut denied = None;
    while let Some(text) = recv_text(&mut owner).await {
        let value: Value = serde_json::from_str(&text).expect("json frame");
        if value["type"] == "denied" {
            denied = Some(value["reason"].clone());
            break;
        }
    }
    assert_eq!(
        denied,
        Some(json!("stale")),
        "the late update was not refused"
    );

    let log = log_path(dir.path(), ITEM).expect("log path");
    let logged = std::fs::metadata(&log).map_or(0, |meta| meta.len());
    assert_eq!(logged, 0, "the late update reached the log");

    let mut fresh = join(relay.port, ITEM, OWNER_TOKEN, "?epoch=2&format=1")
        .await
        .expect("fresh client joins");
    assert_eq!(expect_json(&mut fresh, "hello").await["epoch"], 2);
    let room = relay.state.hub.get(ITEM).expect("fresh room");
    let inner = room.inner.lock().await;
    let txn = inner.doc.transact();
    assert_eq!(
        txn.encode_state_as_update_v1(&StateVector::default()),
        decode(&restored)
            .transact()
            .encode_state_as_update_v1(&StateVector::default()),
        "the fresh room is not the restored doc"
    );
}

#[tokio::test]
async fn ws_grant_check_failure_closes_socket() {
    let dir = TempDir::new("fail-closed");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let failing = Arc::new(AccessFails {
        inner: store.clone(),
        fail: AtomicBool::new(false),
        fail_writer: AtomicBool::new(false),
    });
    let relay = Relay::start(dir.path(), failing.clone(), PERSIST).await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    failing.fail.store(true, Ordering::SeqCst);
    send_frame(&mut guest, update_frame(text_update("after"))).await;

    // Fail closed: the socket gets `denied` with reason storage, then closes.
    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "storage");
    expect_close(&mut guest).await;
    hub::persist_all(&relay.state).await;
    let saved = text_of(&store.doc(ITEM).expect("doc row").state);
    assert!(
        !saved.contains("after"),
        "update applied while access unknown"
    );
}

#[tokio::test]
async fn ws_revoke_rechecks_only_affected_rooms() {
    const OTHER: &str = "other-item";
    let dir = TempDir::new("revoke-scope");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    seed(&store, OTHER, Vec::new()).await;
    let grant = grant_edit(&store, ITEM).await;
    let _other_grant = grant_edit(&store, OTHER).await;
    let failing = Arc::new(AccessFails {
        inner: store.clone(),
        fail: AtomicBool::new(false),
        fail_writer: AtomicBool::new(false),
    });
    let relay = Relay::start(dir.path(), failing.clone(), PERSIST).await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    let mut other = join(relay.port, OTHER, GUEST_TOKEN, Q1)
        .await
        .expect("other item joins");
    let _other_hello = next_json(&mut other).await;

    // Every access check now fails, so a recheck of an open room shows as `denied`.
    failing.fail.store(true, Ordering::SeqCst);
    let url = relay.url(&format!("/grants/{grant}"));
    let (status, _) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);

    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "storage");
    // A grant on ITEM does not touch OTHER's room: it must not be rechecked.
    let quiet = tokio::time::timeout(Duration::from_millis(500), recv_text(&mut other)).await;
    assert!(quiet.is_err(), "unrelated room was rechecked: {quiet:?}");
}

/// An idle socket (no frames sent) is told `revoked` and closed once its grant lapses: only the
/// grant timer can notice, because nothing else reaches the room.
#[tokio::test]
async fn ws_idle_socket_closes_when_grant_lapses() {
    let dir = TempDir::new("grant-lapse");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    // Store expiry is wall-clock time, so the grant lapses about a second from now.
    let now_ms = i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("after epoch")
            .as_millis(),
    )
    .expect("fits in i64");
    let grant = NewGrant {
        owner: OWNER.to_owned(),
        scope: "item".to_owned(),
        target_id: ITEM.to_owned(),
        grantee_user: GUEST.to_owned(),
        permission: Permission::Edit,
        expires_at: Some(format_instant(now_ms + 1_000)),
    };
    store.create_grant(&grant).await.expect("create grant");
    let relay = Relay::start_with(
        dir.path(),
        store.clone(),
        PERSIST,
        Duration::from_millis(50),
    )
    .await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    let denied = expect_json(&mut guest, "denied").await;
    assert_eq!(denied["reason"], "revoked");
    expect_close(&mut guest).await;
}

#[tokio::test]
async fn ws_refuses_frame_over_two_megabytes() {
    let dir = TempDir::new("max-frame");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    let oversize = vec![0_u8; 2 * 1024 * 1024 + 1];
    send_frame(&mut guest, oversize).await;
    expect_close(&mut guest).await;
}

#[tokio::test]
async fn seed_refuses_document_owned_by_another_user() {
    let dir = TempDir::new("seed-owner");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}"));
    let body = json!({"kind": "canvas"});
    let (guest_status, _) =
        http(reqwest::Method::POST, &url, GUEST_TOKEN, Some(body.clone())).await;
    assert_eq!(guest_status, 409);
    let (owner_status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(owner_status, 200);
}

#[tokio::test]
async fn grant_refuses_grantee_that_is_not_a_uuid() {
    let dir = TempDir::new("grant-uuid");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url("/grants");
    let bad = json!({"scope": "item", "target_id": ITEM, "grantee_user": "guest-2", "permission": "edit"});
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(bad)).await;
    assert_eq!(status, 400);
    let good = json!({
        "scope": "item",
        "target_id": ITEM,
        "grantee_user": "6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b",
        "permission": "edit"
    });
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(good)).await;
    assert_eq!(status, 200);
}

#[tokio::test]
async fn seed_refuses_item_id_that_cannot_name_a_log() {
    let dir = TempDir::new("seed-unsafe-id");
    let store = Arc::new(MemoryStore::new());
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url("/shared-docs/doc%2F1");
    let body = json!({"kind": "canvas"});
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn seed_refuses_document_that_is_closing() {
    let dir = TempDir::new("seed-closing");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    store
        .set_status(ITEM, DocStatus::Closing)
        .await
        .expect("mark closing");
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url(&format!("/shared-docs/{ITEM}"));
    let (status, _) = http(
        reqwest::Method::POST,
        &url,
        OWNER_TOKEN,
        Some(json!({"kind": "canvas"})),
    )
    .await;
    assert_eq!(status, 409);
}

#[tokio::test]
async fn grant_refuses_expires_at_that_is_not_a_timestamp() {
    let dir = TempDir::new("grant-expiry");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url("/grants");
    let grantee = "6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b";
    let bad = json!({"scope": "item", "target_id": ITEM, "grantee_user": grantee,
        "permission": "edit", "expires_at": "next tuesday"});
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(bad)).await;
    assert_eq!(status, 400);
    let good = json!({"scope": "item", "target_id": ITEM, "grantee_user": grantee,
        "permission": "edit", "expires_at": "2099-01-01T00:00:00Z"});
    let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(good)).await;
    assert_eq!(status, 200);
}

#[tokio::test]
async fn grant_refuses_expires_at_that_is_an_impossible_date() {
    let dir = TempDir::new("grant-impossible-date");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    // Shaped like a timestamp but not a real one: each must be a 400, not a 500 from Postgres.
    let url = relay.url("/grants");
    let grantee = "6f1c2a3e-4b5d-4e6f-8a7b-9c0d1e2f3a4b";
    for expires in [
        "2099-13-01T00:00:00Z",
        "2099-02-30T00:00:00Z",
        "2099-02-29T00:00:00Z",
    ] {
        let body = json!({"scope": "item", "target_id": ITEM, "grantee_user": grantee,
            "permission": "edit", "expires_at": expires});
        let (status, _) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
        assert_eq!(status, 400, "accepted {expires}");
    }
}

#[tokio::test]
async fn revoke_refuses_grant_id_that_is_not_a_uuid() {
    let dir = TempDir::new("revoke-id");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url("/grants/not-a-uuid");
    let (status, _) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 400);
}

/// Rounds the join-versus-idle-release race runs for.
const RACE_ROUNDS: usize = 300;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn join_racing_idle_release_never_strands_a_client() {
    let dir = TempDir::new("join-race");
    let store = Arc::new(MemoryStore::new());
    let now = Arc::new(AtomicI64::new(START_MS));
    let state = build_state(dir.path(), store, PERSIST, GRANT_CHECK_IDLE, now);
    let race = async {
        for _ in 0..RACE_ROUNDS {
            let row = DocRow {
                item_id: ITEM.to_owned(),
                owner: OWNER.to_owned(),
                kind: "canvas".to_owned(),
                project_id: None,
                workspace_id: None,
                epoch: 1,
                format_version: 1,
                state: Vec::new(),
                status: DocStatus::Open,
            };
            let room = hub::open_room(&state, row).await.expect("open room");
            let joiner = {
                let (state, room) = (state.clone(), room.clone());
                tokio::spawn(async move { hub::admit(&state.hub, &room).await.is_some() })
            };
            let releaser = {
                let (state, room) = (state.clone(), room.clone());
                tokio::spawn(async move { hub::remove_if_idle(&state.hub, &room).await })
            };
            let joined = joiner.await.expect("join task");
            releaser.await.expect("release task");
            // A client counted into the room must find the room still open: the idle
            // release cannot remove a room that has a client.
            if joined {
                assert!(
                    state.hub.is_current(&room),
                    "a joined client was left outside the hub"
                );
            }
            // Clear the round so the next one opens a fresh room.
            let _ = state.hub.remove(ITEM);
        }
    };
    tokio::time::timeout(Duration::from_secs(60), race)
        .await
        .expect("race rounds finish");
}

#[tokio::test]
async fn renew_after_demotion_from_owner_is_lost() {
    let dir = TempDir::new("demoted-renew");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let owner_grant = NewGrant {
        owner: OWNER.to_owned(),
        scope: "item".to_owned(),
        target_id: ITEM.to_owned(),
        grantee_user: GUEST.to_owned(),
        permission: Permission::Owner,
        expires_at: None,
    };
    let grant_id = store
        .create_grant(&owner_grant)
        .await
        .expect("create owner grant")
        .id;
    let relay = Relay::start_with(
        dir.path(),
        store.clone(),
        PERSIST,
        Duration::from_millis(50),
    )
    .await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;
    send_text(&mut guest, r#"{"type":"lease.acquire","device":"d1"}"#).await;
    let _granted = expect_json(&mut guest, "lease.granted").await;

    // Demote the guest to edit mid-lease: the owner grant goes, an edit grant replaces it.
    store
        .revoke_grant(OWNER, &grant_id)
        .await
        .expect("revoke owner grant");
    store
        .create_grant(&NewGrant {
            permission: Permission::Edit,
            ..owner_grant
        })
        .await
        .expect("create edit grant");

    // The recheck demotes the socket and gives the lease up (lease.handover reaches the room).
    let (handover, renew) = tokio::time::timeout(Duration::from_secs(10), async {
        let handover = expect_json(&mut guest, "lease.handover").await;
        send_text(&mut guest, r#"{"type":"lease.renew","device":"d1"}"#).await;
        let renew = expect_json(&mut guest, "lease.lost").await;
        (handover, renew)
    })
    .await
    .expect("demotion releases the lease and the renew is answered");
    assert_eq!(handover["type"], "lease.handover");
    assert_eq!(renew["type"], "lease.lost");
}

#[tokio::test]
async fn lease_not_granted_when_writer_record_fails() {
    let dir = TempDir::new("writer-fails");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    store
        .create_grant(&NewGrant {
            owner: OWNER.to_owned(),
            scope: "item".to_owned(),
            target_id: ITEM.to_owned(),
            grantee_user: GUEST.to_owned(),
            permission: Permission::Owner,
            expires_at: None,
        })
        .await
        .expect("create owner grant");
    let failing = Arc::new(AccessFails {
        inner: store.clone(),
        fail: AtomicBool::new(false),
        fail_writer: AtomicBool::new(false),
    });
    let relay = Relay::start(dir.path(), failing.clone(), PERSIST).await;

    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("guest joins");
    let _hello = next_json(&mut guest).await;

    tokio::time::timeout(Duration::from_secs(10), async {
        // The record of the lease cannot be written, so the grant is refused and not kept.
        failing.fail_writer.store(true, Ordering::SeqCst);
        send_text(&mut guest, r#"{"type":"lease.acquire","device":"d1"}"#).await;
        let denied = expect_json(&mut guest, "denied").await;
        assert_eq!(denied["reason"], "storage");

        // A different device can take the lease, so nothing was left held by d1.
        failing.fail_writer.store(false, Ordering::SeqCst);
        send_text(&mut guest, r#"{"type":"lease.acquire","device":"d2"}"#).await;
        let granted = expect_json(&mut guest, "lease.granted").await;
        assert_eq!(granted["type"], "lease.granted");
    })
    .await
    .expect("refused acquire leaves no lease behind");
}

/// A socket whose session expires is closed with `token-expired` on the next grant tick, even
/// when the client sends nothing; the client reconnects with a fresh token.
#[tokio::test]
async fn idle_socket_closes_when_its_session_expires() {
    let dir = TempDir::new("token-expiry-idle");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("seed")).await;
    let relay = Relay::start_with(
        dir.path(),
        store.clone(),
        PERSIST,
        Duration::from_millis(50),
    )
    .await;

    let mut owner = join(relay.port, ITEM, EXPIRING_TOKEN, Q1)
        .await
        .expect("owner joins");
    let hello = next_json(&mut owner).await;
    assert_eq!(hello["type"], "hello");
    relay.now.store(EXPIRING_AT_MS, Ordering::SeqCst);

    let denied = expect_json(&mut owner, "denied").await;
    assert_eq!(denied["reason"], "token-expired");
    expect_close(&mut owner).await;
}

/// An update sent after the session expired is refused and the socket closed, even before the
/// idle grant tick comes round.
#[tokio::test]
async fn update_after_session_expiry_is_refused() {
    let dir = TempDir::new("token-expiry-update");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("seed")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, EXPIRING_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    relay.now.store(EXPIRING_AT_MS, Ordering::SeqCst);
    send_frame(&mut owner, update_frame(map_update("late", "edit"))).await;

    let denied = expect_json(&mut owner, "denied").await;
    assert_eq!(denied["reason"], "token-expired");
    expect_close(&mut owner).await;
    let row = store.doc(ITEM).expect("doc row");
    assert!(!map_has(&row.state, "late"), "the late update was saved");
    if let Some(room) = relay.state.hub.get(ITEM) {
        let inner = room.inner.lock().await;
        assert_eq!(
            inner.log.byte_len().expect("log len"),
            0,
            "the late update was logged"
        );
    }
}

/// A session that has already expired cannot open a socket.
#[tokio::test]
async fn expired_session_cannot_join() {
    let dir = TempDir::new("token-expired-join");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("seed")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    assert_http_status(join(relay.port, ITEM, EXPIRED_TOKEN, Q1).await, 401);
}

/// A client that floods updates past its budget is told `rate-limited` and closed; it rejoins
/// and resyncs. Updates inside the budget are all kept.
#[tokio::test]
async fn update_flood_past_the_budget_is_refused() {
    let dir = TempDir::new("update-rate");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("seed")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    // The relay clock does not move, so no token comes back during the flood.
    let burst = usize::try_from(ws::UPDATE_BURST).expect("burst fits usize");
    for i in 0..=burst {
        send_frame(&mut owner, update_frame(map_update(&format!("k{i}"), "v"))).await;
    }

    let denied = expect_json(&mut owner, "denied").await;
    assert_eq!(denied["reason"], "rate-limited");
    expect_close(&mut owner).await;
    let kept = format!("k{}", burst - 1);
    tokio::time::timeout(Duration::from_secs(5), async {
        while !map_has(&store.doc(ITEM).expect("doc row").state, &kept) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("an update inside the budget was lost");
    let saved = store.doc(ITEM).expect("doc row").state;
    assert!(
        !map_has(&saved, &format!("k{burst}")),
        "the update past the budget was applied"
    );
}

/// One user may hold at most `MAX_SOCKETS_PER_USER` sockets; the next is refused with 429 until
/// one closes.
#[tokio::test]
async fn sockets_per_user_are_capped() {
    let dir = TempDir::new("socket-cap");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, text_update("seed")).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut open = Vec::new();
    for _ in 0..quota::MAX_SOCKETS_PER_USER {
        let mut ws = join(relay.port, ITEM, OWNER_TOKEN, Q1)
            .await
            .expect("join under the cap");
        let _hello = next_json(&mut ws).await;
        open.push(ws);
    }
    assert_http_status(join(relay.port, ITEM, OWNER_TOKEN, Q1).await, 429);
    // Another user is not affected.
    let _grant = grant_edit(&store, ITEM).await;
    let mut guest = join(relay.port, ITEM, GUEST_TOKEN, Q1)
        .await
        .expect("another user joins");
    let _hello = next_json(&mut guest).await;

    let mut first = open.remove(0);
    first.close(None).await.expect("close");
    expect_close(&mut first).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(mut ws) = join(relay.port, ITEM, OWNER_TOKEN, Q1).await {
                let _hello = next_json(&mut ws).await;
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("a closed socket frees its slot");
}

/// One user may have at most `MAX_ROOMS_PER_USER` documents open at once; another socket on an
/// already open one is still fine.
#[tokio::test]
async fn open_documents_per_user_are_capped() {
    let dir = TempDir::new("room-cap");
    let store = Arc::new(MemoryStore::new());
    let items: Vec<String> = (0..=quota::MAX_ROOMS_PER_USER)
        .map(|i| format!("doc-{i}"))
        .collect();
    for item in &items {
        seed(&store, item, text_update("seed")).await;
    }
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let mut open = Vec::new();
    for item in &items[..quota::MAX_ROOMS_PER_USER] {
        let mut ws = join(relay.port, item, OWNER_TOKEN, Q1)
            .await
            .expect("join under the cap");
        let _hello = next_json(&mut ws).await;
        open.push(ws);
    }
    let last = &items[quota::MAX_ROOMS_PER_USER];
    assert_http_status(join(relay.port, last, OWNER_TOKEN, Q1).await, 429);
    let mut again = join(relay.port, &items[0], OWNER_TOKEN, Q1)
        .await
        .expect("a second socket on an open document");
    let _hello = next_json(&mut again).await;
}

#[tokio::test]
async fn received_grants_route_lists_caller_grants() {
    let dir = TempDir::new("received-grants");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url("/grants/received");
    let (status, body) = http(reqwest::Method::GET, &url, GUEST_TOKEN, None).await;
    assert_eq!(status, 200);
    let grants = body["grants"].as_array().expect("grants array");
    assert_eq!(grants.len(), 1);
    assert_eq!(grants[0]["target_id"], ITEM);

    let (owner_status, owner_body) = http(reqwest::Method::GET, &url, OWNER_TOKEN, None).await;
    assert_eq!(owner_status, 200);
    assert_eq!(
        owner_body["grants"].as_array().expect("grants array").len(),
        0
    );
}

/// A grantee outside the owner's lab cannot read the owner's profile, so the relay
/// names the sharer itself; an owner with no name on file stays unnamed.
#[tokio::test]
async fn received_grants_carry_the_owner_name() {
    let dir = TempDir::new("received-grants-name");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;
    let url = relay.url("/grants/received");

    let (_, unnamed) = http(reqwest::Method::GET, &url, GUEST_TOKEN, None).await;
    assert!(unnamed["grants"][0]["owner_name"].is_null(), "{unnamed}");

    store.set_profile_name(OWNER, "Prof Owner");
    let (status, body) = http(reqwest::Method::GET, &url, GUEST_TOKEN, None).await;
    assert_eq!(status, 200);
    assert_eq!(body["grants"][0]["owner_name"], "Prof Owner");
    assert_eq!(body["grants"][0]["owner"], OWNER);
}

/// Someone who came in through a link, or sits outside the owner's lab, is not in
/// the owner's directory; the relay names them so the Share dialog can.
#[tokio::test]
async fn the_owner_s_grants_carry_the_grantee_name() {
    let dir = TempDir::new("grants-grantee-name");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let _grant = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;
    let url = relay.url(&format!("/grants?target_id={ITEM}"));

    let (_, unnamed) = http(reqwest::Method::GET, &url, OWNER_TOKEN, None).await;
    assert!(unnamed["grants"][0]["grantee_name"].is_null(), "{unnamed}");

    store.set_profile_name(GUEST, "Guest Person");
    let (status, body) = http(reqwest::Method::GET, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);
    assert_eq!(body["grants"][0]["grantee_name"], "Guest Person");
}

#[tokio::test]
async fn received_grants_route_requires_sign_in() {
    let dir = TempDir::new("received-grants-anon");
    let store = Arc::new(MemoryStore::new());
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let response = reqwest::get(relay.url("/grants/received"))
        .await
        .expect("http call");
    assert_eq!(response.status().as_u16(), 401);
}

/// Makes a share link to `ITEM` as the owner; returns the plaintext token.
async fn make_link(relay: &Relay, permission: &str, expires_at: Option<&str>) -> String {
    let body = json!({"scope": "item", "target_id": ITEM, "permission": permission,
        "expires_at": expires_at});
    let url = relay.url("/grants/link");
    let (status, reply) = http(reqwest::Method::POST, &url, OWNER_TOKEN, Some(body)).await;
    assert_eq!(status, 200, "{reply}");
    reply["token"].as_str().expect("token").to_owned()
}

async fn redeem(relay: &Relay, token: &str, as_token: &str) -> (u16, Value) {
    let url = relay.url("/links/redeem");
    http(
        reqwest::Method::POST,
        &url,
        as_token,
        Some(json!({"token": token})),
    )
    .await
}

#[tokio::test]
async fn a_share_link_gives_whoever_redeems_it_one_grant() {
    let dir = TempDir::new("link-redeem");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let token = make_link(&relay, "comment", Some("2099-01-01T00:00:00Z")).await;
    assert_eq!(
        store.access(ITEM, GUEST).await.unwrap(),
        None,
        "the link alone grants nobody"
    );

    let (status, first) = redeem(&relay, &token, GUEST_TOKEN).await;
    assert_eq!(status, 200, "{first}");
    assert_eq!(first["target_id"], ITEM);
    assert_eq!(first["scope"], "item");
    assert_eq!(first["permission"], "comment");
    assert_eq!(first["grant"]["grantee_user"], GUEST);
    assert_eq!(first["grant"]["expires_at"], "2099-01-01T00:00:00Z");
    assert_eq!(
        store.access(ITEM, GUEST).await.unwrap(),
        Some(Permission::Comment)
    );

    // A second redeem reuses the grant rather than piling up rows.
    let (status, again) = redeem(&relay, &token, GUEST_TOKEN).await;
    assert_eq!(status, 200);
    assert_eq!(again["grant"]["id"], first["grant"]["id"]);
    let grants = store.list_grants(OWNER, Some(ITEM)).await.unwrap();
    let to_guest = grants
        .iter()
        .filter(|g| g.grantee_user.as_deref() == Some(GUEST));
    assert_eq!(to_guest.count(), 1);
}

/// Someone already shared with by name keeps that one grant when they open a
/// link that ends sooner: a second row would list them twice, and Remove on one
/// row would leave them the other.
#[tokio::test]
async fn a_link_redeemed_by_someone_already_shared_with_adds_no_grant() {
    let dir = TempDir::new("link-redeem-held");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let held = grant_edit(&store, ITEM).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let token = make_link(&relay, "view", Some("2099-01-01T00:00:00Z")).await;
    let (status, reply) = redeem(&relay, &token, GUEST_TOKEN).await;
    assert_eq!(status, 200, "{reply}");
    assert_eq!(reply["grant"]["id"], held);
    let grants = store.list_grants(OWNER, Some(ITEM)).await.unwrap();
    let to_guest = grants
        .iter()
        .filter(|g| g.grantee_user.as_deref() == Some(GUEST));
    assert_eq!(to_guest.count(), 1);
}

#[tokio::test]
async fn only_the_hash_of_a_share_link_is_kept_or_sent() {
    let dir = TempDir::new("link-hash");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let token = make_link(&relay, "view", None).await;
    let grants = store.list_grants(OWNER, Some(ITEM)).await.unwrap();
    assert_eq!(grants.len(), 1);
    assert_eq!(grants[0].grantee_user, None);
    assert_eq!(
        grants[0].link_hash.as_deref(),
        Some(link_hash(&token).as_str())
    );

    let url = relay.url(&format!("/grants?target_id={ITEM}"));
    let (status, listed) = http(reqwest::Method::GET, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);
    let text = listed.to_string();
    assert!(
        !text.contains(&token) && !text.contains(&link_hash(&token)),
        "{text}"
    );
    assert!(!text.contains("link_hash"), "{text}");
}

#[tokio::test]
async fn a_revoked_unknown_or_lapsed_link_redeems_to_nothing() {
    let dir = TempDir::new("link-dead");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let token = make_link(&relay, "edit", None).await;
    let id = store.list_grants(OWNER, Some(ITEM)).await.unwrap()[0]
        .id
        .clone();
    let url = relay.url(&format!("/grants/{id}"));
    let (status, _) = http(reqwest::Method::DELETE, &url, OWNER_TOKEN, None).await;
    assert_eq!(status, 200);
    assert_eq!(redeem(&relay, &token, GUEST_TOKEN).await.0, 404, "revoked");

    assert_eq!(
        redeem(&relay, "wl_nothing", GUEST_TOKEN).await.0,
        404,
        "unknown"
    );
    assert_eq!(redeem(&relay, "", GUEST_TOKEN).await.0, 400, "empty");

    let lapsed = make_link(&relay, "edit", Some("2000-01-01T00:00:00Z")).await;
    assert_eq!(redeem(&relay, &lapsed, GUEST_TOKEN).await.0, 404, "lapsed");
    assert_eq!(store.access(ITEM, GUEST).await.unwrap(), None);
}

#[tokio::test]
async fn only_the_owner_makes_an_item_link_and_never_an_owner_one() {
    let dir = TempDir::new("link-owner");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let url = relay.url("/grants/link");
    let link = |permission: &str, scope: &str| json!({"scope": scope, "target_id": ITEM, "permission": permission});
    let post = |token: &'static str, body: Value| {
        let url = url.clone();
        async move { http(reqwest::Method::POST, &url, token, Some(body)).await.0 }
    };
    assert_eq!(post(GUEST_TOKEN, link("view", "item")).await, 403);
    assert_eq!(post("tok-nobody", link("view", "item")).await, 401);
    assert_eq!(post(OWNER_TOKEN, link("owner", "item")).await, 400);
    assert_eq!(post(OWNER_TOKEN, link("view", "folder")).await, 400);
    let bad_expiry = json!({"scope": "item", "target_id": ITEM, "permission": "view",
        "expires_at": "2099-02-30T00:00:00Z"});
    assert_eq!(post(OWNER_TOKEN, bad_expiry).await, 400);
    assert!(store.list_grants(OWNER, None).await.unwrap().is_empty());
}

#[tokio::test]
async fn the_owner_redeeming_their_own_link_gets_no_grant() {
    let dir = TempDir::new("link-self");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), PERSIST).await;

    let token = make_link(&relay, "view", None).await;
    let (status, reply) = redeem(&relay, &token, OWNER_TOKEN).await;
    assert_eq!(status, 200);
    assert_eq!(reply["grant"], Value::Null);
    assert_eq!(reply["target_id"], ITEM);
    assert_eq!(
        store.list_grants(OWNER, None).await.unwrap().len(),
        1,
        "just the link"
    );
    assert_eq!(redeem(&relay, &token, "tok-nobody").await.0, 401);
}

#[tokio::test]
async fn shutdown_rooms_closes_clients_and_blocks_post_shutdown_updates() {
    let dir = TempDir::new("shutdown");
    let store = Arc::new(MemoryStore::new());
    seed(&store, ITEM, Vec::new()).await;
    let relay = Relay::start(dir.path(), store.clone(), Duration::from_secs(3600)).await;

    let mut owner = join(relay.port, ITEM, OWNER_TOKEN, Q1)
        .await
        .expect("owner joins");
    let _hello = next_json(&mut owner).await;
    send_frame(&mut owner, update_frame(text_update("before"))).await;
    wait_for_room(&relay.state, ITEM, "before").await;

    hub::shutdown_rooms(&relay.state).await;
    let shutdown = expect_json(&mut owner, "shutdown").await;
    assert_eq!(shutdown["type"], "shutdown");
    expect_close(&mut owner).await;

    hub::persist_all(&relay.state).await;
    let saved = text_of(&store.doc(ITEM).expect("doc row").state);
    assert!(saved.contains("before"), "pre-shutdown update was lost");
}
