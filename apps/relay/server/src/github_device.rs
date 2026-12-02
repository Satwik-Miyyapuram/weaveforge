//! GitHub's OAuth device flow, relayed for the web app: `POST /api/github/device/code`
//! and `POST /api/github/device/token`. github.com sends no CORS headers on its device
//! endpoints, so the browser cannot call them directly. The relay forwards each call with
//! the public client id (the same one the desktop shell uses) and no client secret, and
//! returns GitHub's JSON body and status unchanged. Nothing here is logged: the body and
//! the token stay out of the relay's logs.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Extension;
use axum::Router;
use axum::body::Bytes;
use axum::extract::DefaultBodyLimit;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use serde::Deserialize;
use url::form_urlencoded::byte_serialize;

use crate::capped_body::{REPLY_CAP, read_capped};
use crate::limiter::{Limit, RateLimiter};

/// The GitHub OAuth App's client id: public, not a secret. Same default as the desktop shell.
const CLIENT_ID: &str = "Ov23liGTr77x2QN93Qmw";
/// Private repos need `repo`; nothing else is asked for. Same as the desktop shell.
const SCOPE: &str = "repo";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
const DEVICE_CODE_PATH: &str = "/api/github/device/code";
const DEVICE_TOKEN_PATH: &str = "/api/github/device/token";
const GITHUB_DEVICE_CODE: &str = "login/device/code";
const GITHUB_TOKEN: &str = "login/oauth/access_token";
/// Largest request body either route reads; anything bigger is refused before it is read.
const MAX_BODY: usize = 1024;
/// Longest device code GitHub issues is far shorter; a longer one is not ours to forward.
const MAX_DEVICE_CODE: usize = 100;
const JSON: &str = "application/json";
const UNREACHABLE: &str = r#"{"error":"github_unreachable"}"#;
const BAD_DEVICE_CODE: &str = r#"{"error":"bad_device_code"}"#;
const RATE_LIMITED: &str = r#"{"error":"rate_limited"}"#;
/// Thirty calls in a burst and one every two seconds per caller: a sign-in polls every
/// five seconds, so one person never meets it.
pub const DEVICE_LIMIT: Limit = Limit {
    capacity: 30.0,
    refill_per_second: 0.5,
};

/// Where the device flow's two calls go: the HTTP client and GitHub's base URL.
/// Production uses `https://github.com`; tests point `base` at a local stand-in.
#[derive(Clone)]
pub struct GithubDeviceUpstream {
    /// The client every call goes through.
    pub client: reqwest::Client,
    /// GitHub's base URL, without a trailing slash, e.g. `https://github.com`.
    pub base: String,
}

impl GithubDeviceUpstream {
    /// The production upstream: github.com, through a client that follows no redirect
    /// (a 3xx becomes 502) and gives up after 20 seconds. `fallback` is used only if that
    /// client cannot be built (a TLS backend fault, which breaks `fallback` too).
    #[must_use]
    pub fn production(fallback: reqwest::Client) -> Self {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or(fallback);
        Self {
            client,
            base: "https://github.com".to_owned(),
        }
    }
}

/// The body `POST /api/github/device/token` takes.
#[derive(Deserialize)]
struct TokenRequest {
    /// The device code the browser got from `/api/github/device/code`.
    device_code: String,
}

/// The device-flow routes, each with the upstream and the 1 KB body cap attached.
/// Generic over the state so the relay's router can merge them; they read no state.
pub fn routes<S>(upstream: GithubDeviceUpstream) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route(DEVICE_CODE_PATH, post(device_code))
        .route(DEVICE_TOKEN_PATH, post(device_token))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(Extension(Arc::new(upstream)))
        .layer(Extension(Arc::new(RateLimiter::new(DEVICE_LIMIT))))
}

/// `POST /api/github/device/code`: asks GitHub for a device code and user code.
/// The request body is read only to enforce the size cap; its content is ignored.
async fn device_code(
    Extension(upstream): Extension<Arc<GithubDeviceUpstream>>,
    Extension(callers): Extension<Arc<RateLimiter>>,
    headers: HeaderMap,
    _body: Bytes,
) -> Response {
    if let Err(retry) = callers.take(&caller(&headers), Instant::now()) {
        return too_many(retry);
    }
    forward(
        &upstream,
        GITHUB_DEVICE_CODE,
        &[("client_id", CLIENT_ID), ("scope", SCOPE)],
    )
    .await
}

/// `POST /api/github/device/token`: polls GitHub for the access token. GitHub's
/// `authorization_pending` and `slow_down` replies pass through unchanged.
async fn device_token(
    Extension(upstream): Extension<Arc<GithubDeviceUpstream>>,
    Extension(callers): Extension<Arc<RateLimiter>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(retry) = callers.take(&caller(&headers), Instant::now()) {
        return too_many(retry);
    }
    let Ok(request) = serde_json::from_slice::<TokenRequest>(&body) else {
        return refuse(StatusCode::BAD_REQUEST, BAD_DEVICE_CODE);
    };
    if !valid_device_code(&request.device_code) {
        return refuse(StatusCode::BAD_REQUEST, BAD_DEVICE_CODE);
    }
    forward(
        &upstream,
        GITHUB_TOKEN,
        &[
            ("client_id", CLIENT_ID),
            ("device_code", &request.device_code),
            ("grant_type", DEVICE_GRANT),
        ],
    )
    .await
}

/// Who is calling: `cf-connecting-ip`, which Cloudflare sets to the client address
/// (the origin is reachable only through the tunnel, so it cannot be forged), else the
/// last `x-forwarded-for` entry, else one shared key.
fn caller(headers: &HeaderMap) -> String {
    let header = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    header("cf-connecting-ip")
        .or_else(|| header("x-forwarded-for").and_then(|value| value.rsplit(',').next()))
        .map(str::trim)
        .filter(|ip| !ip.is_empty())
        .unwrap_or("direct")
        .to_owned()
}

/// A 429 with `Retry-After` in whole seconds.
fn too_many(retry_after: u64) -> Response {
    let mut response = refuse(StatusCode::TOO_MANY_REQUESTS, RATE_LIMITED);
    if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
        let _ = response.headers_mut().insert(RETRY_AFTER, value);
    }
    response
}

/// A device code is at most 100 characters of ASCII letters, digits, `_` or `-`.
fn valid_device_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= MAX_DEVICE_CODE
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// POSTs `pairs` as a form to `path` on GitHub and returns GitHub's status and JSON body.
/// A network failure, a status other than 2xx or 4xx, or a reply over the size cap, becomes 502.
async fn forward(upstream: &GithubDeviceUpstream, path: &str, pairs: &[(&str, &str)]) -> Response {
    let url = format!("{}/{path}", upstream.base.trim_end_matches('/'));
    let form = pairs
        .iter()
        .map(|(key, value)| format!("{}={}", encode(key), encode(value)))
        .collect::<Vec<_>>()
        .join("&");
    let sent = upstream
        .client
        .post(url)
        .header("accept", JSON)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await;
    let Ok(response) = sent else {
        return refuse(StatusCode::BAD_GATEWAY, UNREACHABLE);
    };
    let status =
        StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !(status.is_success() || status.is_client_error()) {
        return refuse(StatusCode::BAD_GATEWAY, UNREACHABLE);
    }
    match read_capped(response, REPLY_CAP).await {
        Some(bytes) => (status, [("content-type", JSON)], bytes).into_response(),
        None => refuse(StatusCode::BAD_GATEWAY, UNREACHABLE),
    }
}

/// One form value, percent-encoded the way `application/x-www-form-urlencoded` wants.
fn encode(text: &str) -> String {
    byte_serialize(text.as_bytes()).collect()
}

/// A JSON error reply with a fixed body.
fn refuse(status: StatusCode, body: &'static str) -> Response {
    (status, [("content-type", JSON)], body).into_response()
}
