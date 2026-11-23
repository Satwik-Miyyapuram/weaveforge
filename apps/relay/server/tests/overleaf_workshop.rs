//! `/api/overleaf/workshop/*` over the HTTP router, against a stand-in for Overleaf and PostgREST.
#![allow(clippy::unwrap_used, clippy::expect_used, missing_docs)]

mod common;

use std::sync::Arc;

use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use common::{Reply, Seen, Upstream, response, serve};
use serde_json::{Value, json};
use tower::ServiceExt;
use wf_core::overleaf_workshop::{SEALED_SESSION_PREFIX, is_session_id};
use wf_relay::relay::route::RelayConfig;
use wf_relay_server::config::Config;
use wf_relay_server::credential_crypto::{MISSING_KEY, seal};
use wf_relay_server::limiter::{PAGE_FETCH_LIMIT, PASTE_FETCH_LIMIT, RateLimiter};
use wf_relay_server::routes::{AppState, app};
use wf_relay_server::settings::SettingsConfig;
use wf_relay_server::storage::StorageConfig;
use wf_relay_server::url_meta::MetaUpstreams;

const SESSION: &str = "Bearer a.b.c";
const AUTH_USER: &str = "/auth/v1/user";
const TABLE: &str = "/rest/v1/overleaf_workshop_sessions";
const PREFIX: &str = "/api/overleaf/workshop";
const KEY: &str = "test-key";
const ID: &str = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
const COOKIE: &str = "sid=secret-cookie";
const COMPILE: &str = "/project/p1/compile";
const META: &str = r#"<meta name="ol-user_id" content="u1"><meta name="ol-usersEmail" content="a@b.c"><meta name="ol-csrfToken" content="csrf-1">"#;
const COOKIE_REQUIRED: &str = "An Overleaf session cookie is required.";
const LOGIN_FAILED: &str = "Failed to get User ID.";
const NOT_FOUND: &str = "Overleaf session not found. Sign in again.";
const SESSION_ID_INVALID: &str =
    "A valid Overleaf session id is required. Sign in to Overleaf first.";
const PROJECT_ID_INVALID: &str = "A valid Overleaf project id is required.";
const SESSION_REQUIRED: &str = "Session id required.";
const COOKIE_TOO_LONG: &str = "The Overleaf session cookie is too long.";
const LOAD_FAILED: &str = "Could not load the Overleaf session.";
const REMOVE_FAILED: &str = "Could not remove the Overleaf session.";
const NO_PDF: &str = "The compile produced no PDF.";
const NOT_DOWNLOADED: &str = "The PDF could not be downloaded.";

fn json_reply(status: u16, body: &str) -> Reply {
    response(
        status,
        &[("Content-Type", "application/json")],
        body.as_bytes(),
    )
}

/// The Overleaf pages a cookie login reads: the user meta and the socket.io set-cookie.
fn login_routes() -> Vec<(&'static str, Vec<Reply>)> {
    vec![
        ("/project", vec![response(200, &[], META.as_bytes())]),
        (
            "/socket.io/socket.io.js",
            vec![response(
                200,
                &[("Set-Cookie", "connect.sid=abc; Path=/")],
                b"",
            )],
        ),
    ]
}

/// An upstream where `a.b.c` is user `user-1` and the cookie logs in. The given routes win.
async fn upstream(rest: Vec<(&'static str, Vec<Reply>)>) -> Upstream {
    let mut routes = rest;
    routes.extend(login_routes());
    routes.push((AUTH_USER, vec![json_reply(200, r#"{"id":"user-1"}"#)]));
    serve(routes).await
}

/// A stored session row holding `COOKIE`, sealed with `KEY`.
fn row_reply() -> Reply {
    let sealed = seal(COOKIE, Some(KEY)).expect("seal");
    json_reply(200, &json!([{"cookie_ciphertext": sealed}]).to_string())
}

/// Settings that send Overleaf requests to the stand-in, without retry delay.
fn settings(up: &Upstream, key: Option<&str>) -> SettingsConfig {
    SettingsConfig {
        overleaf_base: format!("http://127.0.0.1:{}/", up.port),
        overleaf_retry_ms: 0,
        credential_key: key.map(str::to_owned),
        ..SettingsConfig::default()
    }
}

fn state(up: &Upstream, settings: SettingsConfig) -> Arc<AppState> {
    let supabase = format!("http://127.0.0.1:{}", up.port);
    Arc::new(AppState {
        config: Config {
            data_url: format!("{supabase}/rest/v1"),
            supabase_url: supabase,
            anon_key: "anon".to_string(),
            service_role_key: "service".to_string(),
            jwt_secret: Some("secret".to_string()),
            allowed_origins: Vec::new(),
            bind: "127.0.0.1:0".parse().expect("addr"),
        },
        client: reqwest::Client::new(),
        relay: RelayConfig::production(),
        upstreams: MetaUpstreams::production(),
        pages: RateLimiter::new(PAGE_FETCH_LIMIT),
        pastes: RateLimiter::new(PASTE_FETCH_LIMIT),
        storage: StorageConfig::default(),
        settings,
    })
}

/// A request to `uri`, with the session header when `auth` is set.
fn request(method: &str, uri: &str, body: &str, auth: bool) -> Request<Body> {
    let mut builder = Request::builder().method(method).uri(uri);
    if auth {
        builder = builder.header("authorization", SESSION);
    }
    builder.body(Body::from(body.to_owned())).expect("request")
}

/// Sends `req` through the router; returns status, headers and the raw body.
async fn call(
    up: &Upstream,
    settings: SettingsConfig,
    req: Request<Body>,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    let response = app(state(up, settings))
        .oneshot(req)
        .await
        .expect("router is infallible");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = to_bytes(response.into_body(), 1 << 20).await.expect("body");
    (status, headers, bytes.to_vec())
}

fn json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).expect("json body")
}

fn error_of(bytes: &[u8]) -> String {
    json(bytes)["error"].as_str().unwrap_or("").to_owned()
}

fn header(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .expect("header")
        .to_str()
        .expect("ascii")
        .to_string()
}

/// The requests the upstream saw whose target starts with `prefix`, in order.
fn calls(up: &Upstream, prefix: &str) -> Vec<Seen> {
    up.seen()
        .into_iter()
        .filter(|seen| seen.target.starts_with(prefix))
        .collect()
}

fn work_body() -> String {
    format!(r#"{{"sessionId":"{ID}","projectId":"p1","rootResourcePath":"main.tex"}}"#)
}

fn session_body() -> String {
    format!(r#"{{"sessionId":"{ID}"}}"#)
}

/// A compile reply whose `outputFiles` holds a `output.pdf` entry served at `/build/output.pdf`.
fn pdf_compile_reply() -> Reply {
    json_reply(
        200,
        r#"{"status":"success","compileGroup":"g","clsiServerId":"s1","outputFiles":[{"path":"output.pdf","url":"/build/output.pdf"}]}"#,
    )
}

#[tokio::test]
async fn session_empty_cookie_is_400() {
    let up = upstream(vec![]).await;
    let req = request(
        "POST",
        &format!("{PREFIX}/session"),
        r#"{"cookies":"   "}"#,
        true,
    );
    let (status, _, body) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&body), COOKIE_REQUIRED);
    assert!(calls(&up, "/project").is_empty());
}

#[tokio::test]
async fn session_without_meta_is_401() {
    let up = upstream(vec![(
        "/project",
        vec![response(200, &[], b"<html></html>")],
    )])
    .await;
    let body = json!({"cookies": COOKIE}).to_string();
    let req = request("POST", &format!("{PREFIX}/session"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(error_of(&reply), LOGIN_FAILED);
    assert!(calls(&up, TABLE).is_empty());
}

#[tokio::test]
async fn session_missing_key_is_502_without_cookie() {
    let up = upstream(vec![]).await;
    let body = json!({"cookies": COOKIE}).to_string();
    let req = request("POST", &format!("{PREFIX}/session"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, None), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), MISSING_KEY);
    assert!(!String::from_utf8_lossy(&reply).contains("secret-cookie"));
    assert!(calls(&up, TABLE).is_empty());
}

/// Signs in with `COOKIE` as `user-1` and returns the sealed session token the route hands back.
async fn sealed_token() -> String {
    let up = upstream(vec![]).await;
    let body = json!({"cookies": COOKIE}).to_string();
    let req = request("POST", &format!("{PREFIX}/session"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::CREATED);
    json(&reply)["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_owned()
}

#[tokio::test]
async fn session_returns_a_sealed_token_and_stores_nothing() {
    let up = upstream(vec![]).await;
    let body = json!({"cookies": COOKIE}).to_string();
    let req = request("POST", &format!("{PREFIX}/session"), &body, true);
    let (status, headers, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(header(&headers, "cache-control"), "no-store");
    let token = json(&reply)["sessionId"]
        .as_str()
        .expect("sessionId")
        .to_owned();
    assert!(token.starts_with(SEALED_SESSION_PREFIX), "{token}");
    assert!(is_session_id(&token), "{token}");
    assert!(!token.contains("secret-cookie"));
    assert!(calls(&up, TABLE).is_empty());
    assert!(calls(&up, "/rest/v1").is_empty());
}

#[tokio::test]
async fn session_tokens_differ_for_the_same_cookie() {
    assert_ne!(sealed_token().await, sealed_token().await);
}

#[tokio::test]
async fn session_cookie_too_long_is_400_before_sign_in() {
    let up = upstream(vec![]).await;
    let long = format!("sid={}", "x".repeat(9 * 1024));
    let body = json!({"cookies": long}).to_string();
    let req = request("POST", &format!("{PREFIX}/session"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&reply), COOKIE_TOO_LONG);
    assert!(calls(&up, "/project").is_empty());
}

#[tokio::test]
async fn sealed_token_lists_projects_without_a_table_read() {
    let token = sealed_token().await;
    let projects = r#"{"projects":[{"_id":"p1","name":"Thesis"}]}"#;
    let up = upstream(vec![("/user/projects", vec![json_reply(200, projects)])]).await;
    let body = json!({"sessionId": token}).to_string();
    let req = request("POST", &format!("{PREFIX}/projects"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json(&reply),
        json!({"projects": [{"id": "p1", "name": "Thesis"}]})
    );
    let sent = calls(&up, "/user/projects");
    assert_eq!(
        sent[0].header("cookie"),
        Some("sid=secret-cookie; connect.sid=abc")
    );
    assert!(calls(&up, TABLE).is_empty());
}

#[tokio::test]
async fn sealed_token_compiles_and_downloads_the_pdf() {
    let token = sealed_token().await;
    let up = upstream(vec![
        (COMPILE, vec![pdf_compile_reply()]),
        ("/build/output.pdf", vec![response(200, &[], b"%PDF-1.7")]),
    ])
    .await;
    let body =
        json!({"sessionId": token, "projectId": "p1", "rootResourcePath": "main.tex"}).to_string();
    let req = request("POST", &format!("{PREFIX}/compile"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json(&reply)["status"], json!("success"));
    let req = request("POST", &format!("{PREFIX}/pdf"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply, b"%PDF-1.7");
    assert!(calls(&up, TABLE).is_empty());
}

#[tokio::test]
async fn another_users_token_is_401_expired() {
    let token = sealed_token().await;
    let up = upstream(vec![(
        AUTH_USER,
        vec![json_reply(200, r#"{"id":"user-2"}"#)],
    )])
    .await;
    let body = json!({"sessionId": token}).to_string();
    let req = request("POST", &format!("{PREFIX}/projects"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json(&reply), json!({"error": NOT_FOUND, "expired": true}));
    assert!(calls(&up, "/project").is_empty());
}

#[tokio::test]
async fn tampered_or_rekeyed_token_is_401_expired() {
    let token = sealed_token().await;
    // A middle character of the ciphertext: every one of its six bits is used.
    let mut tampered = token.clone().into_bytes();
    let at = tampered.len() - 5;
    tampered[at] = if tampered[at] == b'A' { b'B' } else { b'A' };
    let tampered = String::from_utf8(tampered).expect("ascii");
    for (sent, key) in [(tampered.as_str(), KEY), (token.as_str(), "other-key")] {
        let up = upstream(vec![]).await;
        let body = json!({"sessionId": sent}).to_string();
        let req = request("POST", &format!("{PREFIX}/projects"), &body, true);
        let (status, _, reply) = call(&up, settings(&up, Some(key)), req).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{key}");
        assert_eq!(json(&reply), json!({"error": NOT_FOUND, "expired": true}));
        assert!(calls(&up, "/project").is_empty());
    }
}

#[tokio::test]
async fn a_stored_row_envelope_is_not_a_token() {
    // A cookie envelope from the old table, reshaped as a token, carries no token claims.
    let sealed: Value =
        serde_json::from_str(&seal(COOKIE, Some(KEY)).expect("seal")).expect("json");
    let token = format!(
        "{SEALED_SESSION_PREFIX}{}.{}",
        sealed["iv"].as_str().expect("iv"),
        sealed["ciphertext"].as_str().expect("ciphertext")
    );
    let up = upstream(vec![]).await;
    let body = json!({"sessionId": token}).to_string();
    let req = request("POST", &format!("{PREFIX}/projects"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json(&reply), json!({"error": NOT_FOUND, "expired": true}));
}

#[tokio::test]
async fn sealed_token_without_key_is_502() {
    let token = sealed_token().await;
    let up = upstream(vec![]).await;
    let body = json!({"sessionId": token}).to_string();
    let req = request("POST", &format!("{PREFIX}/projects"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, None), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), MISSING_KEY);
}

#[tokio::test]
async fn delete_of_a_sealed_token_is_ok_without_a_database_call() {
    let token = sealed_token().await;
    let up = upstream(vec![]).await;
    let uri = format!("{PREFIX}/session?id={token}");
    let req = request("DELETE", &uri, "", true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json(&reply), json!({"ok": true}));
    assert!(calls(&up, "/rest/v1").is_empty());
}

#[tokio::test]
async fn delete_without_id_is_400() {
    let up = upstream(vec![]).await;
    let req = request("DELETE", &format!("{PREFIX}/session"), "", true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&reply), SESSION_REQUIRED);
    assert!(calls(&up, TABLE).is_empty());
}

#[tokio::test]
async fn delete_removes_own_row_and_is_ok() {
    let up = upstream(vec![(TABLE, vec![response(204, &[], b"")])]).await;
    let uri = format!("{PREFIX}/session?id={ID}");
    let req = request("DELETE", &uri, "", true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json(&reply), json!({"ok": true}));
    let sent = calls(&up, TABLE);
    assert_eq!(sent.len(), 1);
    assert!(sent[0].target.contains(&format!("id=eq.{ID}")));
    assert!(sent[0].target.contains("user_id=eq.user-1"));
}

#[tokio::test]
async fn delete_database_error_is_502() {
    let up = upstream(vec![(
        TABLE,
        vec![json_reply(500, r#"{"code":"XX000","message":"boom"}"#)],
    )])
    .await;
    let uri = format!("{PREFIX}/session?id={ID}");
    let req = request("DELETE", &uri, "", true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), REMOVE_FAILED);
}

#[tokio::test]
async fn projects_bad_session_id_is_400() {
    let up = upstream(vec![]).await;
    let body = json!({"sessionId": "not-a-session"}).to_string();
    let req = request("POST", &format!("{PREFIX}/projects"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&reply), SESSION_ID_INVALID);
    assert!(calls(&up, TABLE).is_empty());
}

#[tokio::test]
async fn projects_missing_row_is_401_expired() {
    let up = upstream(vec![(TABLE, vec![json_reply(200, "[]")])]).await;
    let req = request("POST", &format!("{PREFIX}/projects"), &session_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json(&reply), json!({"error": NOT_FOUND, "expired": true}));
}

#[tokio::test]
async fn projects_maps_id_and_name() {
    let projects = r#"{"projects":[{"_id":"p1","name":"Thesis","extra":1}]}"#;
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        ("/user/projects", vec![json_reply(200, projects)]),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/projects"), &session_body(), true);
    let (status, headers, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(header(&headers, "cache-control"), "no-store");
    assert_eq!(
        json(&reply),
        json!({"projects": [{"id": "p1", "name": "Thesis"}]})
    );
    let sent = calls(&up, "/user/projects");
    assert_eq!(
        sent[0].header("cookie"),
        Some("sid=secret-cookie; connect.sid=abc")
    );
}

/// The `created_at` filter on the stored-session lookup, decoded.
fn created_at_filter(up: &Upstream) -> Option<String> {
    let sent = calls(up, TABLE);
    let query = sent.first()?.target.split_once('?')?.1.to_owned();
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == "created_at")
        .map(|(_, value)| value.into_owned())
}

#[tokio::test]
async fn a_session_older_than_a_day_is_not_loaded() {
    // The row filter, not the reply, does the expiring: PostgREST returns no row for an old
    // session, so the reply is the same 401 `expired` as a missing one.
    let up = upstream(vec![(TABLE, vec![json_reply(200, "[]")])]).await;
    let req = request("POST", &format!("{PREFIX}/projects"), &session_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json(&reply), json!({"error": NOT_FOUND, "expired": true}));
    let filter = created_at_filter(&up).expect("created_at filter");
    // `gt.YYYY-MM-DDTHH:MM:SSZ`; the exact stamp is checked by the unit test on the cutoff.
    assert!(
        filter.starts_with("gt.") && filter.ends_with('Z'),
        "{filter}"
    );
    assert_eq!(filter.len(), "gt.".len() + 19 + 1, "{filter}");
}

#[tokio::test]
async fn compile_and_pdf_lookups_also_expire() {
    for route in ["compile", "pdf"] {
        let up = upstream(vec![(TABLE, vec![json_reply(200, "[]")])]).await;
        let req = request("POST", &format!("{PREFIX}/{route}"), &work_body(), true);
        let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{route}");
        assert_eq!(
            json(&reply),
            json!({"error": NOT_FOUND, "expired": true}),
            "{route}"
        );
        assert!(created_at_filter(&up).is_some(), "{route}");
    }
}

#[tokio::test]
async fn projects_load_error_is_502() {
    let up = upstream(vec![(
        TABLE,
        vec![json_reply(500, r#"{"code":"XX000","message":"boom"}"#)],
    )])
    .await;
    let req = request("POST", &format!("{PREFIX}/projects"), &session_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), LOAD_FAILED);
}

#[tokio::test]
async fn compile_bad_body_is_400() {
    let up = upstream(vec![]).await;
    let body = format!(r#"{{"sessionId":"{ID}","projectId":"a-b","rootResourcePath":"main.tex"}}"#);
    let req = request("POST", &format!("{PREFIX}/compile"), &body, true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error_of(&reply), PROJECT_ID_INVALID);
    assert!(calls(&up, TABLE).is_empty());
}

#[tokio::test]
async fn compile_missing_row_is_401_expired() {
    let up = upstream(vec![(TABLE, vec![json_reply(200, "[]")])]).await;
    let req = request("POST", &format!("{PREFIX}/compile"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(json(&reply), json!({"error": NOT_FOUND, "expired": true}));
}

#[tokio::test]
async fn compile_returns_status_and_output_files() {
    let compiled = r#"{"status":"success","compileGroup":"g","stats":{},"outputFiles":[{"path":"output.pdf","url":"/build/output.pdf"}]}"#;
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![json_reply(200, compiled)]),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/compile"), &work_body(), true);
    let (status, headers, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(header(&headers, "cache-control"), "no-store");
    assert_eq!(
        json(&reply),
        json!({"status": "success", "outputFiles": [{"path": "output.pdf", "url": "/build/output.pdf"}]})
    );
    let sent = calls(&up, COMPILE);
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].header("x-csrf-token"), Some("csrf-1"));
}

#[tokio::test]
async fn compile_overleaf_403_is_502() {
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![response(403, &[], b"denied secret-token")]),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/compile"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), "Overleaf refused the request (HTTP 403).");
}

#[tokio::test]
async fn projects_overleaf_error_is_502_without_its_body() {
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (
            "/user/projects",
            vec![response(500, &[], b"stack trace secret-token")],
        ),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/projects"), &session_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), "Overleaf refused the request (HTTP 500).");
}

#[tokio::test]
async fn pdf_returns_bytes_and_headers() {
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![pdf_compile_reply()]),
        (
            "/build/output.pdf",
            vec![response(200, &[], b"%PDF-1.4 test")],
        ),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
    let (status, headers, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(header(&headers, "content-type"), "application/pdf");
    assert_eq!(header(&headers, "cache-control"), "no-store");
    assert_eq!(reply, b"%PDF-1.4 test");
    let sent = calls(&up, "/build/output.pdf");
    assert_eq!(
        sent[0].header("cookie"),
        Some("sid=secret-cookie; connect.sid=abc")
    );
}

#[tokio::test]
async fn pdf_failure_status_is_502() {
    let failed = r#"{"status":"failure","compileGroup":"g","outputFiles":[]}"#;
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![json_reply(200, failed)]),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), "Compile failed (status failure).");
}

#[tokio::test]
async fn pdf_odd_compile_status_is_not_echoed() {
    let odd = [
        r#"{"status":{"detail":"secret-token"},"outputFiles":[]}"#,
        r#"{"status":"failed at https://overleaf.internal/secret-token","outputFiles":[]}"#,
    ];
    for failed in odd {
        let up = upstream(vec![
            (TABLE, vec![row_reply()]),
            (COMPILE, vec![json_reply(200, failed)]),
        ])
        .await;
        let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
        let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{failed}");
        assert_eq!(
            error_of(&reply),
            "Compile failed (status unknown).",
            "{failed}"
        );
    }
}

#[tokio::test]
async fn pdf_without_output_pdf_is_502() {
    let no_pdf = r#"{"status":"success","compileGroup":"g","outputFiles":[{"path":"main.log","url":"/build/main.log"}]}"#;
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![json_reply(200, no_pdf)]),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), NO_PDF);
}

#[tokio::test]
async fn pdf_empty_download_is_502() {
    // No `/build/output.pdf` route: the stand-in answers 404, so the download is empty.
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![pdf_compile_reply()]),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), NOT_DOWNLOADED);
}

#[tokio::test]
async fn pdf_truncated_download_is_502_not_200() {
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![pdf_compile_reply()]),
        (
            "/build/output.pdf",
            vec![
                response(206, &[("Content-Range", "bytes 0-3/9")], b"%PDF"),
                response(500, &[], b"oops"),
            ],
        ),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error_of(&reply), "Overleaf sent an incomplete PDF.");
}

#[tokio::test]
async fn pdf_on_a_host_outside_the_allowlist_is_502_without_a_fetch() {
    // A live host off the allowlist (`localhost`, not the 127.0.0.1 base) that would serve a PDF.
    let other = serve(vec![(
        "/build/output.pdf",
        vec![response(200, &[], b"%PDF-1.4 evil")],
    )])
    .await;
    let evil = json!({
        "status": "success",
        "compileGroup": "g",
        "clsiServerId": "s1",
        "pdfDownloadDomain": format!("http://localhost:{}", other.port),
        "outputFiles": [{"path": "output.pdf", "url": "/build/output.pdf"}]
    })
    .to_string();
    let up = upstream(vec![
        (TABLE, vec![row_reply()]),
        (COMPILE, vec![json_reply(200, &evil)]),
        (
            "/build/output.pdf",
            vec![response(200, &[], b"%PDF-1.4 test")],
        ),
    ])
    .await;
    let req = request("POST", &format!("{PREFIX}/pdf"), &work_body(), true);
    let (status, _, reply) = call(&up, settings(&up, Some(KEY)), req).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(
        error_of(&reply),
        "Overleaf named a PDF host that is not allowed."
    );
    assert!(calls(&up, "/build/output.pdf").is_empty());
    assert!(other.seen().is_empty());
}
