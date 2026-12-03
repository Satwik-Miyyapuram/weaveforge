//! The GitHub device-flow relay routes, against a stand-in for github.com.
#![allow(clippy::unwrap_used, clippy::expect_used, missing_docs)]

mod common;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Method, Request, StatusCode};
use common::{Upstream, response, serve};
use tower::ServiceExt;
use wf_relay_server::credential_crypto;
use wf_relay_server::github_device::{GithubApp, GithubDeviceUpstream, routes};

const CODE_PATH: &str = "/api/github/device/code";
const TOKEN_PATH: &str = "/api/github/device/token";
const GITHUB_CODE: &str = "/login/device/code";
const GITHUB_TOKEN: &str = "/login/oauth/access_token";
const GRANT: &str = "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code";
const REFRESH_PATH: &str = "/api/github/token/refresh";
const KEY: &str = "test-refresh-key";

/// The device-flow router, pointed at the stand-in.
fn app(up: &Upstream) -> Router {
    routes(GithubDeviceUpstream {
        client: reqwest::Client::new(),
        base: up.base.as_str().trim_end_matches('/').to_owned(),
        app: None,
    })
}

/// The GitHub App the refresh tests configure.
fn github_app() -> GithubApp {
    GithubApp {
        client_id: "Iv23app".to_owned(),
        client_secret: "app-secret".to_owned(),
        key: KEY.to_owned(),
        slug: Some("weaveforge".to_owned()),
    }
}

/// POSTs `body` as JSON to `path`; the status and the body text.
async fn post(up: &Upstream, path: &str, body: String) -> (StatusCode, String) {
    send(app(up), path, body).await
}

/// POSTs `body` as JSON to `path` on the router with the GitHub App configured.
async fn post_app(up: &Upstream, path: &str, body: String) -> (StatusCode, String) {
    send(
        routes(GithubDeviceUpstream {
            client: reqwest::Client::new(),
            base: up.base.as_str().trim_end_matches('/').to_owned(),
            app: Some(github_app()),
        }),
        path,
        body,
    )
    .await
}

async fn send(app: Router, path: &str, body: String) -> (StatusCode, String) {
    let request = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header("content-type", "application/json")
        .body(Body::from(body))
        .expect("request");
    let response = app.oneshot(request).await.expect("infallible");
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1 << 16).await.expect("body");
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

/// A JSON reply from the stand-in.
fn json(status: u16, body: &str) -> common::Reply {
    response(
        status,
        &[("Content-Type", "application/json")],
        body.as_bytes(),
    )
}

#[tokio::test]
async fn code_route_forwards_client_id_and_scope_and_returns_upstream_json() {
    let reply = r#"{"device_code":"dc_1-x","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","interval":5}"#;
    let up = serve(vec![(GITHUB_CODE, vec![json(200, reply)])]).await;
    let (status, body) = post(&up, CODE_PATH, "{}".to_owned()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, reply);
    let sent = up.seen();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].method, "POST");
    assert_eq!(sent[0].header("accept"), Some("application/json"));
    let form = String::from_utf8_lossy(&sent[0].body).into_owned();
    assert!(form.contains("client_id=Ov23liGTr77x2QN93Qmw"), "{form}");
    assert!(form.contains("scope=repo"), "{form}");
}

#[tokio::test]
async fn token_route_forwards_device_code_and_grant_type() {
    let reply = r#"{"access_token":"gho_example","token_type":"bearer","scope":"repo"}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let (status, body) = post(
        &up,
        TOKEN_PATH,
        r#"{"device_code":"abc-123_DEF"}"#.to_owned(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, reply);
    let sent = up.seen();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].header("accept"), Some("application/json"));
    let form = String::from_utf8_lossy(&sent[0].body).into_owned();
    assert!(form.contains("device_code=abc-123_DEF"), "{form}");
    assert!(form.contains(GRANT), "{form}");
    assert!(form.contains("client_id=Ov23liGTr77x2QN93Qmw"), "{form}");
}

#[tokio::test]
async fn bad_device_code_is_400_with_no_upstream_call() {
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, "{}")])]).await;
    let too_long = "a".repeat(101);
    let (status, _) = post(
        &up,
        TOKEN_PATH,
        format!(r#"{{"device_code":"{too_long}"}}"#),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _) = post(&up, TOKEN_PATH, r#"{"device_code":"a b&c"}"#.to_owned()).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(up.seen().is_empty());
}

#[tokio::test]
async fn oversized_body_is_rejected() {
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, "{}")])]).await;
    let padded = format!(r#"{{"device_code":"abc"{}}}"#, " ".repeat(2000));
    let (status, _) = post(&up, TOKEN_PATH, padded).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(up.seen().is_empty());
}

#[tokio::test]
async fn upstream_authorization_pending_passes_through() {
    let reply = r#"{"error":"authorization_pending","error_description":"The authorization request is still pending."}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let (status, body) = post(&up, TOKEN_PATH, r#"{"device_code":"abc123"}"#.to_owned()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, reply);
}

#[tokio::test]
async fn upstream_redirect_or_server_error_is_502() {
    let up = serve(vec![(
        GITHUB_CODE,
        vec![
            response(302, &[("Location", "https://example.com/")], b""),
            json(500, r#"{"oops":1}"#),
        ],
    )])
    .await;
    let client = GithubDeviceUpstream::production(reqwest::Client::new(), None).client;
    let app = routes(GithubDeviceUpstream {
        client,
        base: up.base.as_str().trim_end_matches('/').to_owned(),
        app: None,
    });
    for _ in 0..2 {
        let request = Request::builder()
            .method(Method::POST)
            .uri(CODE_PATH)
            .header("x-forwarded-for", "198.51.100.7")
            .body(Body::from("{}"))
            .expect("request");
        let response = app.clone().oneshot(request).await.expect("infallible");
        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    }
    assert_eq!(up.seen().len(), 2, "the redirect is not followed");
}

#[tokio::test]
async fn one_caller_over_the_limit_gets_429_and_others_do_not() {
    let up = serve(vec![]).await;
    let app = app(&up);
    let call = |ip: &'static str| {
        let app = app.clone();
        async move {
            let request = Request::builder()
                .method(Method::POST)
                .uri(TOKEN_PATH)
                .header("x-forwarded-for", format!("10.0.0.1, {ip}"))
                .body(Body::from(r#"{"device_code":"a b"}"#))
                .expect("request");
            app.oneshot(request).await.expect("infallible")
        }
    };
    for _ in 0..30 {
        assert_eq!(call("203.0.113.9").await.status(), StatusCode::BAD_REQUEST);
    }
    let refused = call("203.0.113.9").await;
    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(refused.headers().contains_key("retry-after"));
    assert_eq!(call("203.0.113.10").await.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn cloudflare_client_ip_is_the_caller_key() {
    let up = serve(vec![]).await;
    let app = app(&up);
    // Behind the tunnel every call shares one x-forwarded-for; cf-connecting-ip tells callers apart.
    let call = |ip: &'static str| {
        let app = app.clone();
        async move {
            let request = Request::builder()
                .method(Method::POST)
                .uri(TOKEN_PATH)
                .header("x-forwarded-for", "127.0.0.1")
                .header("cf-connecting-ip", ip)
                .body(Body::from(r#"{"device_code":"a b"}"#))
                .expect("request");
            app.oneshot(request).await.expect("infallible")
        }
    };
    for _ in 0..30 {
        assert_eq!(call("198.51.100.1").await.status(), StatusCode::BAD_REQUEST);
    }
    assert_eq!(
        call("198.51.100.1").await.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(call("198.51.100.2").await.status(), StatusCode::BAD_REQUEST);
}

/// The JSON reply's field `name` as text.
fn field(body: &str, name: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(body).expect("json reply");
    value.get(name).and_then(|v| v.as_str()).map(str::to_owned)
}

#[tokio::test]
async fn with_the_app_the_code_route_uses_its_client_id() {
    let up = serve(vec![(
        GITHUB_CODE,
        vec![json(200, r#"{"device_code":"dc"}"#)],
    )])
    .await;
    let (status, _) = post_app(&up, CODE_PATH, r#"{"app":true}"#.to_owned()).await;
    assert_eq!(status, StatusCode::OK);
    let form = String::from_utf8_lossy(&up.seen()[0].body).into_owned();
    assert!(form.contains("client_id=Iv23app"), "{form}");
    assert!(
        !form.contains("app-secret"),
        "the device flow sends no secret: {form}"
    );
}

#[tokio::test]
async fn with_the_app_the_refresh_token_leaves_the_relay_only_sealed() {
    let reply = r#"{"access_token":"ghu_a","expires_in":28800,"refresh_token":"ghr_secret1","refresh_token_expires_in":15897600,"token_type":"bearer","scope":""}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let (status, body) = post_app(
        &up,
        TOKEN_PATH,
        r#"{"device_code":"abc","app":true}"#.to_owned(),
    )
    .await;
    let form = String::from_utf8_lossy(&up.seen()[0].body).into_owned();
    assert!(form.contains("client_id=Iv23app"), "{form}");
    assert_eq!(status, StatusCode::OK);
    assert!(!body.contains("ghr_secret1"), "{body}");
    assert_eq!(field(&body, "access_token").as_deref(), Some("ghu_a"));
    let sealed = field(&body, "sealed_refresh").expect("sealed_refresh");
    assert_eq!(
        credential_crypto::open(&sealed, Some(KEY)).unwrap(),
        "ghr_secret1"
    );
    assert_eq!(
        field(&body, "install_url").as_deref(),
        Some("https://github.com/apps/weaveforge/installations/new")
    );
}

#[tokio::test]
async fn with_the_app_a_pending_poll_passes_through() {
    let reply = r#"{"error":"authorization_pending"}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let (status, body) = post_app(
        &up,
        TOKEN_PATH,
        r#"{"device_code":"abc","app":true}"#.to_owned(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, reply);
}

#[tokio::test]
async fn refresh_without_the_app_is_404_with_no_upstream_call() {
    let up = serve(vec![]).await;
    let (status, body) = post(&up, REFRESH_PATH, r#"{"sealed_refresh":"x"}"#.to_owned()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        field(&body, "error").as_deref(),
        Some("refresh_not_configured")
    );
    assert!(up.seen().is_empty());
}

#[tokio::test]
async fn refresh_sends_the_secret_and_reseals_the_new_refresh_token() {
    let reply = r#"{"access_token":"ghu_b","expires_in":28800,"refresh_token":"ghr_secret2","token_type":"bearer"}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let sealed = credential_crypto::seal("ghr_secret1", Some(KEY)).unwrap();
    let request = serde_json::json!({ "sealed_refresh": sealed }).to_string();
    let (status, body) = post_app(&up, REFRESH_PATH, request).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(!body.contains("ghr_secret2"), "{body}");
    assert_eq!(field(&body, "access_token").as_deref(), Some("ghu_b"));
    let resealed = field(&body, "sealed_refresh").expect("sealed_refresh");
    assert_eq!(
        credential_crypto::open(&resealed, Some(KEY)).unwrap(),
        "ghr_secret2"
    );
    let form = String::from_utf8_lossy(&up.seen()[0].body).into_owned();
    for part in [
        "client_id=Iv23app",
        "client_secret=app-secret",
        "grant_type=refresh_token",
        "refresh_token=ghr_secret1",
    ] {
        assert!(form.contains(part), "{part} in {form}");
    }
}

#[tokio::test]
async fn refresh_with_an_altered_seal_is_401_with_no_upstream_call() {
    let up = serve(vec![]).await;
    let sealed = credential_crypto::seal("ghr_secret1", Some("another-key")).unwrap();
    let request = serde_json::json!({ "sealed_refresh": sealed }).to_string();
    let (status, body) = post_app(&up, REFRESH_PATH, request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(field(&body, "error").as_deref(), Some("bad_refresh_token"));
    let (status, _) = post_app(&up, REFRESH_PATH, "{}".to_owned()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(up.seen().is_empty());
}

#[tokio::test]
async fn refresh_github_refuses_is_401() {
    // GitHub answers a spent or revoked refresh token with 200 and an error body.
    let reply = r#"{"error":"bad_refresh_token","error_description":"The refresh token passed is incorrect or expired."}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let sealed = credential_crypto::seal("ghr_old", Some(KEY)).unwrap();
    let request = serde_json::json!({ "sealed_refresh": sealed }).to_string();
    let (status, body) = post_app(&up, REFRESH_PATH, request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(field(&body, "error").as_deref(), Some("bad_refresh_token"));
}

#[test]
fn the_app_is_configured_only_with_id_secret_and_key() {
    let env = |pairs: &'static [(&'static str, &'static str)]| {
        move |key: &str| {
            pairs
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| (*v).to_owned())
        }
    };
    assert!(GithubApp::from_env(env(&[])).is_none());
    assert!(
        GithubApp::from_env(env(&[
            ("GITHUB_APP_CLIENT_ID", "Iv"),
            ("GITHUB_APP_CLIENT_SECRET", "s")
        ]))
        .is_none()
    );
    let app = GithubApp::from_env(env(&[
        ("GITHUB_APP_CLIENT_ID", "Iv"),
        ("GITHUB_APP_CLIENT_SECRET", "s"),
        ("GITHUB_REFRESH_KEY", "k"),
        ("GITHUB_APP_SLUG", " "),
    ]))
    .expect("configured");
    assert_eq!(app.client_id, "Iv");
    assert_eq!(app.slug, None, "a blank slug is no slug");
}

// A client that does not ask for the App (the web build before it, which has no install
// step) keeps the OAuth App even when the relay has the App configured.
#[tokio::test]
async fn with_the_app_a_code_request_without_the_flag_keeps_the_oauth_app() {
    for body in ["{}", "", "not json", r#"{"app":false}"#] {
        let up = serve(vec![(
            GITHUB_CODE,
            vec![json(200, r#"{"device_code":"dc"}"#)],
        )])
        .await;
        let (status, _) = post_app(&up, CODE_PATH, body.to_owned()).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let form = String::from_utf8_lossy(&up.seen()[0].body).into_owned();
        assert!(
            form.contains("client_id=Ov23liGTr77x2QN93Qmw"),
            "{body}: {form}"
        );
    }
}

#[tokio::test]
async fn with_the_app_a_token_request_without_the_flag_keeps_the_oauth_app_unsealed() {
    let reply = r#"{"access_token":"gho_a","token_type":"bearer","scope":"repo"}"#;
    let up = serve(vec![(GITHUB_TOKEN, vec![json(200, reply)])]).await;
    let (status, body) = post_app(&up, TOKEN_PATH, r#"{"device_code":"abc"}"#.to_owned()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, reply, "no seal, no install link");
    let form = String::from_utf8_lossy(&up.seen()[0].body).into_owned();
    assert!(form.contains("client_id=Ov23liGTr77x2QN93Qmw"), "{form}");
}

#[tokio::test]
async fn without_the_app_the_flag_falls_back_to_the_oauth_app() {
    let up = serve(vec![(
        GITHUB_CODE,
        vec![json(200, r#"{"device_code":"dc"}"#)],
    )])
    .await;
    let (status, _) = post(&up, CODE_PATH, r#"{"app":true}"#.to_owned()).await;
    assert_eq!(status, StatusCode::OK);
    let form = String::from_utf8_lossy(&up.seen()[0].body).into_owned();
    assert!(form.contains("client_id=Ov23liGTr77x2QN93Qmw"), "{form}");
}
