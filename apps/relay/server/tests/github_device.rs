//! The GitHub device-flow relay routes, against a stand-in for github.com.
#![allow(clippy::unwrap_used, clippy::expect_used, missing_docs)]

mod common;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Method, Request, StatusCode};
use common::{Upstream, response, serve};
use tower::ServiceExt;
use wf_relay_server::github_device::{GithubDeviceUpstream, routes};

const CODE_PATH: &str = "/api/github/device/code";
const TOKEN_PATH: &str = "/api/github/device/token";
const GITHUB_CODE: &str = "/login/device/code";
const GITHUB_TOKEN: &str = "/login/oauth/access_token";
const GRANT: &str = "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code";

/// The device-flow router, pointed at the stand-in.
fn app(up: &Upstream) -> Router {
    routes(GithubDeviceUpstream {
        client: reqwest::Client::new(),
        base: up.base.as_str().trim_end_matches('/').to_owned(),
    })
}

/// POSTs `body` as JSON to `path`; the status and the body text.
async fn post(up: &Upstream, path: &str, body: String) -> (StatusCode, String) {
    let request = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header("content-type", "application/json")
        .body(Body::from(body))
        .expect("request");
    let response = app(up).oneshot(request).await.expect("infallible");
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
    let client = GithubDeviceUpstream::production(reqwest::Client::new()).client;
    let app = routes(GithubDeviceUpstream {
        client,
        base: up.base.as_str().trim_end_matches('/').to_owned(),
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
