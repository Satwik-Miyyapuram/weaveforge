//! GitHub's OAuth device flow, relayed for the web app: `POST /api/github/device/code`
//! and `POST /api/github/device/token`. github.com sends no CORS headers on its device
//! endpoints, so the browser cannot call them directly. The relay forwards each call with
//! the public client id (the same one the desktop shell uses) and no client secret, and
//! returns GitHub's JSON body and status unchanged. Nothing here is logged: the body and
//! the token stay out of the relay's logs.
//!
//! With a GitHub App configured ([`GithubApp`]) and asked for by the client (`"app": true`
//! on both device calls; other clients keep the OAuth App), GitHub also hands out a refresh token.
//! The relay never returns it in the clear: it seals it with the server's key, the browser
//! keeps only the sealed copy, and `POST /api/github/token/refresh` trades it (with the
//! App's secret, which never leaves the server) for a fresh access token and a new seal.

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
use crate::credential_crypto;
use crate::limiter::{Limit, RateLimiter};

/// The GitHub OAuth App's client id: public, not a secret. Same default as the desktop shell.
const CLIENT_ID: &str = "Ov23liGTr77x2QN93Qmw";
/// Private repos need `repo`; nothing else is asked for. Same as the desktop shell.
const SCOPE: &str = "repo";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
const DEVICE_CODE_PATH: &str = "/api/github/device/code";
const DEVICE_TOKEN_PATH: &str = "/api/github/device/token";
const REFRESH_PATH: &str = "/api/github/token/refresh";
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
const REFRESH_NOT_CONFIGURED: &str = r#"{"error":"refresh_not_configured"}"#;
const BAD_REFRESH_TOKEN: &str = r#"{"error":"bad_refresh_token"}"#;
const SEAL_FAILED: &str = r#"{"error":"seal_failed"}"#;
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
    /// The GitHub App whose user tokens expire and refresh; `None` keeps the OAuth App.
    pub app: Option<GithubApp>,
}

/// A GitHub App with expiring user tokens. Its access tokens last 8 hours and its refresh
/// tokens about 6 months; refreshing needs the client secret, so only the relay can do it.
#[derive(Clone)]
pub struct GithubApp {
    /// The App's client id (public).
    pub client_id: String,
    /// The App's client secret; sent only to GitHub's refresh call.
    pub client_secret: String,
    /// The key refresh tokens are sealed with before they leave the relay.
    pub key: String,
    /// The App's URL name, for the "install the App" link; `None` sends no link.
    pub slug: Option<String>,
}

impl GithubApp {
    /// The App from `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and
    /// `GITHUB_REFRESH_KEY`, plus the optional `GITHUB_APP_SLUG`. Any of the three missing
    /// or blank means no App.
    pub fn from_env(get: impl Fn(&str) -> Option<String>) -> Option<Self> {
        let read = |key: &str| {
            get(key)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        Some(Self {
            client_id: read("GITHUB_APP_CLIENT_ID")?,
            client_secret: read("GITHUB_APP_CLIENT_SECRET")?,
            key: read("GITHUB_REFRESH_KEY")?,
            slug: read("GITHUB_APP_SLUG"),
        })
    }
}

impl GithubDeviceUpstream {
    /// The production upstream: github.com, through a client that follows no redirect
    /// (a 3xx becomes 502) and gives up after 20 seconds. `fallback` is used only if that
    /// client cannot be built (a TLS backend fault, which breaks `fallback` too).
    #[must_use]
    pub fn production(fallback: reqwest::Client, app: Option<GithubApp>) -> Self {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or(fallback);
        Self {
            client,
            base: "https://github.com".to_owned(),
            app,
        }
    }

    /// The App when the caller asked for it and one is configured. A caller that does
    /// not ask (a client with no install step) keeps the OAuth App.
    fn app_for(&self, wants_app: bool) -> Option<&GithubApp> {
        self.app.as_ref().filter(|_| wants_app)
    }
}

/// The client id of `app`, or the OAuth App's without one.
fn client_id(app: Option<&GithubApp>) -> &str {
    app.map_or(CLIENT_ID, |app| app.client_id.as_str())
}

/// The body `POST /api/github/device/code` takes; any body without `"app": true`,
/// empty or not JSON included, asks for the OAuth App.
#[derive(Deserialize, Default)]
struct CodeRequest {
    /// The caller wants the GitHub App's device flow.
    #[serde(default)]
    app: bool,
}

/// The body `POST /api/github/device/token` takes.
#[derive(Deserialize)]
struct TokenRequest {
    /// The device code the browser got from `/api/github/device/code`.
    device_code: String,
    /// The caller asked for the App when it got the device code.
    #[serde(default)]
    app: bool,
}

/// The body `POST /api/github/token/refresh` takes.
#[derive(Deserialize)]
struct RefreshRequest {
    /// The sealed refresh token the relay handed out last.
    sealed_refresh: String,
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
        .route(REFRESH_PATH, post(refresh_token))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .layer(Extension(Arc::new(upstream)))
        .layer(Extension(Arc::new(RateLimiter::new(DEVICE_LIMIT))))
}

/// `POST /api/github/device/code`: asks GitHub for a device code and user code.
/// `{"app": true}` in the body asks for the GitHub App; anything else gets the OAuth App.
async fn device_code(
    Extension(upstream): Extension<Arc<GithubDeviceUpstream>>,
    Extension(callers): Extension<Arc<RateLimiter>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(retry) = callers.take(&caller(&headers), Instant::now()) {
        return too_many(retry);
    }
    let request = serde_json::from_slice::<CodeRequest>(&body).unwrap_or_default();
    let app = upstream.app_for(request.app);
    forward(
        &upstream,
        GITHUB_DEVICE_CODE,
        &[("client_id", client_id(app)), ("scope", SCOPE)],
    )
    .await
}

/// `POST /api/github/device/token`: polls GitHub for the access token. GitHub's
/// `authorization_pending` and `slow_down` replies pass through unchanged. With the App
/// (asked for by `"app": true`, as on the code request),
/// the token reply's refresh token is swapped for its sealed copy and the install link.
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
    let app = upstream.app_for(request.app);
    let reply = exchange(
        &upstream,
        GITHUB_TOKEN,
        &[
            ("client_id", client_id(app)),
            ("device_code", &request.device_code),
            ("grant_type", DEVICE_GRANT),
        ],
    )
    .await;
    let Some((status, bytes)) = reply else {
        return unreachable();
    };
    let Some(app) = app.filter(|_| status.is_success()) else {
        return json_reply(status, bytes);
    };
    match sealed_reply(app, &bytes) {
        Sealed::Token(mut reply) => {
            if let Some(slug) = &app.slug {
                let link = format!("https://github.com/apps/{slug}/installations/new");
                let _ = reply.insert("install_url".to_owned(), link.into());
            }
            json_reply(status, serde_json::Value::Object(reply).to_string())
        }
        Sealed::NoToken => json_reply(status, bytes),
        Sealed::Failed => refuse(StatusCode::INTERNAL_SERVER_ERROR, SEAL_FAILED),
    }
}

/// `POST /api/github/token/refresh`: opens the sealed refresh token, trades it with GitHub
/// for a new access token, and returns that with the new refresh token sealed. A seal this
/// relay did not make, or GitHub refusing the token, is 401 `bad_refresh_token`.
async fn refresh_token(
    Extension(upstream): Extension<Arc<GithubDeviceUpstream>>,
    Extension(callers): Extension<Arc<RateLimiter>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(retry) = callers.take(&caller(&headers), Instant::now()) {
        return too_many(retry);
    }
    let Some(app) = upstream.app.as_ref() else {
        return refuse(StatusCode::NOT_FOUND, REFRESH_NOT_CONFIGURED);
    };
    let Some(refresh) = serde_json::from_slice::<RefreshRequest>(&body)
        .ok()
        .and_then(|request| credential_crypto::open(&request.sealed_refresh, Some(&app.key)).ok())
    else {
        return refuse(StatusCode::UNAUTHORIZED, BAD_REFRESH_TOKEN);
    };
    let reply = exchange(
        &upstream,
        GITHUB_TOKEN,
        &[
            ("client_id", &app.client_id),
            ("client_secret", &app.client_secret),
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh),
        ],
    )
    .await;
    let Some((status, bytes)) = reply else {
        return unreachable();
    };
    if !status.is_success() {
        return refuse(StatusCode::UNAUTHORIZED, BAD_REFRESH_TOKEN);
    }
    match sealed_reply(app, &bytes) {
        Sealed::Token(reply) => json_reply(status, serde_json::Value::Object(reply).to_string()),
        Sealed::NoToken => refuse(StatusCode::UNAUTHORIZED, BAD_REFRESH_TOKEN),
        Sealed::Failed => refuse(StatusCode::INTERNAL_SERVER_ERROR, SEAL_FAILED),
    }
}

/// A token reply with its refresh token sealed.
enum Sealed {
    /// The reply, `refresh_token` replaced by `sealed_refresh`.
    Token(serde_json::Map<String, serde_json::Value>),
    /// No `access_token` in the reply: pending, slow down, or GitHub's error.
    NoToken,
    /// The refresh token could not be sealed.
    Failed,
}

/// Swaps the reply's `refresh_token` for `sealed_refresh`, sealed with the App's key.
fn sealed_reply(app: &GithubApp, bytes: &[u8]) -> Sealed {
    let Ok(serde_json::Value::Object(mut reply)) = serde_json::from_slice(bytes) else {
        return Sealed::NoToken;
    };
    if !reply
        .get("access_token")
        .is_some_and(serde_json::Value::is_string)
    {
        return Sealed::NoToken;
    }
    if let Some(serde_json::Value::String(refresh)) = reply.remove("refresh_token") {
        match credential_crypto::seal(&refresh, Some(&app.key)) {
            Ok(sealed) => {
                let _ = reply.insert("sealed_refresh".to_owned(), sealed.into());
            }
            Err(_) => return Sealed::Failed,
        }
    }
    Sealed::Token(reply)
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
async fn forward(upstream: &GithubDeviceUpstream, path: &str, pairs: &[(&str, &str)]) -> Response {
    match exchange(upstream, path, pairs).await {
        Some((status, bytes)) => json_reply(status, bytes),
        None => unreachable(),
    }
}

/// The 502 reply for GitHub out of reach or answering out of bounds.
fn unreachable() -> Response {
    refuse(StatusCode::BAD_GATEWAY, UNREACHABLE)
}

/// POSTs `pairs` as a form to `path` on GitHub; GitHub's status and body. A network
/// failure, a status other than 2xx or 4xx, or a reply over the size cap, is `None`
/// ([`unreachable`]).
async fn exchange(
    upstream: &GithubDeviceUpstream,
    path: &str,
    pairs: &[(&str, &str)],
) -> Option<(StatusCode, Vec<u8>)> {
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
    let response = sent.ok()?;
    let status =
        StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !(status.is_success() || status.is_client_error()) {
        return None;
    }
    read_capped(response, REPLY_CAP)
        .await
        .map(|bytes| (status, bytes))
}

/// A JSON reply with `status` and `body`.
fn json_reply(status: StatusCode, body: impl IntoResponse) -> Response {
    (status, [("content-type", JSON)], body).into_response()
}

/// One form value, percent-encoded the way `application/x-www-form-urlencoded` wants.
fn encode(text: &str) -> String {
    byte_serialize(text.as_bytes()).collect()
}

/// A JSON error reply with a fixed body.
fn refuse(status: StatusCode, body: &'static str) -> Response {
    (status, [("content-type", JSON)], body).into_response()
}
