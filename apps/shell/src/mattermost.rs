//! Mattermost sign-in in a window of its own, and the post sent from the shell. Ported from the retired Electron shell.

use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use tauri::Manager;
use tokio::sync::watch;

use crate::commands::ShellError;
use crate::util::lock_or_recover;

/// The server URL is not an http(s) URL.
pub const BAD_SERVER_URL: &str = "Mattermost server URL must be a valid http(s) URL.";
/// A post is missing its token, channel or message.
pub const POST_NEEDS_FIELDS: &str = "Mattermost post needs a token, a channel and a message.";
/// The sign-in window could not be opened.
pub const SIGN_IN_NOT_OPENED: &str = "Could not open the Mattermost sign-in window.";
/// The Mattermost server could not be reached.
pub const SERVER_UNREACHABLE: &str = "Could not reach the Mattermost server.";

const SIGNIN_LABEL: &str = "mattermost-signin";
const SIGNIN_TITLE: &str = "Sign in to Mattermost";
const SESSION_COOKIE: &str = "MMAUTHTOKEN";
const POLL: Duration = Duration::from_secs(1);
const GIVE_UP: Duration = Duration::from_secs(10 * 60);
const CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const POST_TIMEOUT: Duration = Duration::from_secs(15);
/// Most characters of a structured Mattermost error message forwarded to the page.
const REPLY_CHARS: usize = 200;
/// Bytes read from a refusal before it is cut; enough to parse a small JSON error reply.
const ERROR_BODY_BYTES: usize = 8192;

/// What a sign-in answers: the token, or the message the page shows.
pub type SignInOutcome = Result<Option<String>, String>;
/// The sign-in in flight, if any: a receiver that gets the outcome once it is known.
pub type SignInSlot = std::sync::Mutex<Option<watch::Receiver<Option<SignInOutcome>>>>;

/// The one sign-in at a time, shared by every caller (the TS `open ??=`).
static IN_FLIGHT: SignInSlot = std::sync::Mutex::new(None);

/// A Mattermost post as the page sends it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MattermostPost {
    /// The server's address, http or https.
    pub server_url: String,
    /// The session token from sign-in.
    pub token: String,
    /// The channel to post in.
    pub channel_id: String,
    /// The message text.
    pub message: String,
}

/// The server's answer to a post: its status, and the body only when it refused.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MattermostReply {
    /// HTTP status.
    #[specta(type = u32)]
    pub status: u16,
    /// The error body, cut to 2000 chars; empty on success.
    pub body: String,
}

/// Where the sign-in cookie comes from; a fake in tests, the window in the app.
pub trait CookieSource {
    /// The `MMAUTHTOKEN` value for the server, if set.
    fn auth_cookie(&self) -> impl Future<Output = Option<String>> + Send;
    /// Whether the sign-in window is still open.
    fn is_open(&self) -> bool;
}

/// Alibaba Cloud instance metadata IPv4 address.
const ALIBABA_METADATA_V4: Ipv4Addr = Ipv4Addr::new(100, 100, 100, 200);
/// AWS EC2 IPv6 IMDS address (`fd00:ec2::254`).
const AWS_IMDS_V6: Ipv6Addr = Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254);

/// Whether an IPv4 address is a link-local, cloud metadata, unspecified, broadcast, multicast, or
/// documentation target. RFC 1918 LAN addresses and loopback remain allowed for self-hosted servers.
fn is_blocked_v4(ip: Ipv4Addr) -> bool {
    ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || ip == ALIBABA_METADATA_V4
}

/// Whether an IPv6 address is link-local (`fe80::/10`), AWS EC2 IPv6 IMDS (`fd00:ec2::254`),
/// unspecified, multicast, or wraps a blocked IPv4 (IPv4-mapped or IPv4-compatible).
fn is_blocked_v6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() {
        return false;
    }
    if ip == AWS_IMDS_V6 {
        return true;
    }
    if let Some(v4) = ip.to_ipv4_mapped().or_else(|| ip.to_ipv4()) {
        return is_blocked_v4(v4);
    }
    let seg0 = ip.segments()[0];
    let is_link_local = (seg0 & 0xffc0) == 0xfe80;
    is_link_local || ip.is_unspecified() || ip.is_multicast()
}

/// Whether `ip` is blocked as a Mattermost target.
fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_v4(v4),
        IpAddr::V6(v6) => is_blocked_v6(v6),
    }
}

/// Whether a normalized lowercase hostname (without trailing dot) is a known cloud metadata host.
fn is_blocked_hostname(lower: &str) -> bool {
    matches!(
        lower,
        "metadata.google.internal" | "metadata.goog" | "instance-data"
    )
}

/// Extracts the bare host string, stripping IPv6 brackets when present.
fn bare_host(url: &reqwest::Url) -> Option<&str> {
    let host = url.host_str()?;
    Some(
        host.strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(host),
    )
}

/// Whether `url` targets a loopback host (`localhost`, `127.0.0.0/8`, `::1`).
fn is_loopback_host(url: &reqwest::Url) -> bool {
    let Some(host) = bare_host(url) else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Whether `url` targets a cloud metadata hostname or link-local/unspecified address.
fn is_blocked_host(url: &reqwest::Url) -> bool {
    let Some(host) = bare_host(url) else {
        return true;
    };
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if is_blocked_hostname(&lower) {
        return true;
    }
    lower.parse::<IpAddr>().is_ok_and(is_blocked_ip)
}

/// Filters resolved socket addresses against `is_blocked_ip`; errors if no allowed address remains.
fn filter_resolved_addrs(
    host: &str,
    addrs: impl IntoIterator<Item = SocketAddr>,
) -> Result<Vec<SocketAddr>, String> {
    let allowed: Vec<SocketAddr> = addrs
        .into_iter()
        .filter(|addr| !is_blocked_ip(addr.ip()))
        .collect();
    if allowed.is_empty() {
        return Err(format!("{host} resolved to no allowed addresses"));
    }
    Ok(allowed)
}

/// Custom DNS resolver for Mattermost HTTP clients: allows self-hosted RFC 1918 LAN and loopback
/// addresses while filtering out link-local, cloud metadata, unspecified, multicast, and broadcast
/// addresses after DNS resolution.
struct MattermostResolver;

impl Resolve for MattermostResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move { resolve_allowed_addrs(&host).await })
    }
}

async fn resolve_allowed_addrs(
    host: &str,
) -> Result<Addrs, Box<dyn std::error::Error + Send + Sync>> {
    let bare = host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host);
    let lower = bare.trim_end_matches('.').to_ascii_lowercase();
    if is_blocked_hostname(&lower) {
        return Err(format!("{host} is a blocked host").into());
    }
    let resolved: Vec<SocketAddr> = if let Ok(ip) = lower.parse::<IpAddr>() {
        vec![SocketAddr::new(ip, 0)]
    } else {
        tokio::net::lookup_host((bare, 0))
            .await
            .map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })?
            .collect()
    };
    let allowed = filter_resolved_addrs(host, resolved)?;
    Ok(Box::new(allowed.into_iter()))
}

/// The server's origin as an `https` URL (or loopback `http` for local development),
/// refusing link-local/cloud-metadata addresses and embedded credentials.
///
/// # Errors
/// `BAD_SERVER_URL` when the text is not an allowed Mattermost server URL.
pub fn check_server_url(raw: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(raw.trim_matches(crate::fetch::is_js_space))
        .map_err(|_| BAD_SERVER_URL.to_owned())?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(BAD_SERVER_URL.to_owned());
    }
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(&url) => {}
        _ => return Err(BAD_SERVER_URL.to_owned()),
    }
    if is_blocked_host(&url) {
        return Err(BAD_SERVER_URL.to_owned());
    }
    reqwest::Url::parse(&url.origin().ascii_serialization()).map_err(|_| BAD_SERVER_URL.to_owned())
}

/// True when the token signs in as a user (2xx from `/api/v4/users/me`), so a stale cookie is not saved.
pub async fn verify_token(
    client: &reqwest::Client,
    server: &reqwest::Url,
    token: &str,
    timeout: Duration,
) -> bool {
    let Ok(url) = server.join("/api/v4/users/me") else {
        return false;
    };
    let sent = client
        .get(url)
        .header(AUTHORIZATION, format!("Bearer {token}"))
        .timeout(timeout)
        .send()
        .await;
    matches!(sent, Ok(reply) if reply.status().is_success())
}

/// Polls `source` every `poll` until `check` accepts a cookie. Returns None when the window
/// closes or `give_up` passes. A rejected cookie is not checked again until it changes.
pub async fn wait_for_token<C, F, Fut>(
    source: &C,
    check: F,
    poll: Duration,
    give_up: Duration,
) -> Option<String>
where
    C: CookieSource,
    F: Fn(String) -> Fut,
    Fut: Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + give_up;
    let mut rejected: Option<String> = None;
    while source.is_open() && tokio::time::Instant::now() < deadline {
        if let Some(token) = source.auth_cookie().await.filter(|t| !t.is_empty())
            && rejected.as_deref() != Some(token.as_str())
        {
            if check(token.clone()).await {
                return Some(token);
            }
            rejected = Some(token);
        }
        tokio::time::sleep(poll).await;
    }
    None
}

/// The sign-in cookie named `cookie`, read from the open window `label` for the server's URL.
pub(crate) struct WindowCookies {
    pub(crate) app: tauri::AppHandle,
    pub(crate) server: tauri::Url,
    pub(crate) label: &'static str,
    pub(crate) cookie: &'static str,
}

impl CookieSource for WindowCookies {
    async fn auth_cookie(&self) -> Option<String> {
        let window = self.app.get_webview_window(self.label)?;
        let cookies = window.cookies_for_url(self.server.clone()).ok()?;
        cookies
            .into_iter()
            .find(|c| c.name() == self.cookie)
            .map(|c| c.value().to_owned())
    }

    fn is_open(&self) -> bool {
        self.app.get_webview_window(self.label).is_some()
    }
}

/// What a sign-in window is called: its window label and title.
pub(crate) struct SignInWindow {
    pub(crate) label: &'static str,
    pub(crate) title: &'static str,
}

const MATTERMOST_WINDOW: SignInWindow = SignInWindow {
    label: SIGNIN_LABEL,
    title: SIGNIN_TITLE,
};

/// Opens a login page in a fresh in-memory window. Popups are always denied; each one goes
/// through the shared outside-open rules (`crate::open_outside`), so no script-driven window is
/// ever created.
///
/// # Errors
/// `()` when the window cannot be built; each caller answers its own message.
pub(crate) fn open_window(
    app: &tauri::AppHandle,
    spec: &SignInWindow,
    login: tauri::Url,
) -> Result<(), ()> {
    let popup_app = app.clone();
    crate::browser_args::with_browser_args(tauri::WebviewWindowBuilder::new(
        app,
        spec.label,
        tauri::WebviewUrl::External(login),
    ))
    .title(spec.title)
    .inner_size(520.0, 760.0)
    .incognito(true)
    .on_new_window(move |url, _features| {
        crate::open_outside(&popup_app, &url);
        tauri::webview::NewWindowResponse::Deny
    })
    .build()
    .map(|_| ())
    .map_err(|_| ())
}

/// The one sign-in at a time. A caller that finds one in flight waits for its outcome, and
/// the first caller's run is the only one that runs. The slot is cleared on every exit.
///
/// # Errors
/// Whatever `run` answers, or `SIGN_IN_NOT_OPENED` when the slot's lock is poisoned.
pub async fn shared_sign_in<F, Fut>(slot: &SignInSlot, run: F) -> SignInOutcome
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = SignInOutcome>,
{
    // Check and claim the slot under one lock, so two callers cannot both start a run.
    let claim = {
        let mut held = slot.lock().map_err(|_| SIGN_IN_NOT_OPENED.to_owned())?;
        match held.clone() {
            Some(joined) => Err(joined),
            None => {
                let (tx, rx) = watch::channel(None);
                *held = Some(rx);
                Ok(tx)
            }
        }
    };
    let tx = match claim {
        Ok(tx) => tx,
        Err(mut joined) => {
            return match joined.wait_for(Option::is_some).await {
                Ok(outcome) => (*outcome).clone().unwrap_or(Ok(None)),
                Err(_) => Ok(None),
            };
        }
    };
    let _clear = ClearSlot(slot);
    let outcome = run().await;
    let _ = tx.send_replace(Some(outcome.clone()));
    outcome
}

/// Empties the sign-in slot when dropped, so an early return or a cancelled sign-in frees it.
struct ClearSlot<'a>(&'a SignInSlot);

impl Drop for ClearSlot<'_> {
    fn drop(&mut self) {
        *lock_or_recover(self.0) = None;
    }
}

/// Signs in on the server's login page; answers the token, or None if the window closed first.
/// A second caller gets the first caller's answer, whatever server it asked for.
///
/// # Errors
/// `BAD_SERVER_URL`, or `SIGN_IN_NOT_OPENED` when the window cannot be built.
pub async fn mattermost_sign_in_with(
    app: &tauri::AppHandle,
    server_url: String,
) -> Result<Option<String>, String> {
    let server = check_server_url(&server_url)?;
    shared_sign_in(&IN_FLIGHT, move || sign_in_window(app, server)).await
}

/// Opens the window for `server` (or joins one already open) and waits for its token.
async fn sign_in_window(
    app: &tauri::AppHandle,
    server: reqwest::Url,
) -> Result<Option<String>, String> {
    let login = server
        .join("/login")
        .ok()
        .and_then(|u| tauri::Url::parse(u.as_str()).ok())
        .ok_or_else(|| SIGN_IN_NOT_OPENED.to_owned())?;
    // A second click joins the open window: both callers poll the same cookies.
    if app.get_webview_window(SIGNIN_LABEL).is_none() {
        open_window(app, &MATTERMOST_WINDOW, login).map_err(|()| SIGN_IN_NOT_OPENED.to_owned())?;
    }
    let client = shared_post_client()?;
    let cookies = WindowCookies {
        app: app.clone(),
        server: tauri::Url::parse(server.as_str()).map_err(|_| BAD_SERVER_URL.to_owned())?,
        label: SIGNIN_LABEL,
        cookie: SESSION_COOKIE,
    };
    let (client_ref, server_ref) = (client, &server);
    let token =
        wait_for_token(
            &cookies,
            |token: String| async move {
                verify_token(client_ref, server_ref, &token, CHECK_TIMEOUT).await
            },
            POLL,
            GIVE_UP,
        )
        .await;
    if let Some(window) = app.get_webview_window(SIGNIN_LABEL) {
        let _ = window.close();
    }
    Ok(token)
}

/// Sends one post from the shell, where the server's CORS policy does not apply.
///
/// Empty token, channel or message are refused here, whereas TS lets the server refuse them.
///
/// # Errors
/// `BAD_SERVER_URL`, `POST_NEEDS_FIELDS` for an empty field, or `SERVER_UNREACHABLE` on a network failure.
pub async fn post_with(
    client: &reqwest::Client,
    post: &MattermostPost,
    timeout: Duration,
) -> Result<MattermostReply, String> {
    let server = check_server_url(&post.server_url)?;
    if post.token.is_empty() || post.channel_id.is_empty() || post.message.is_empty() {
        return Err(POST_NEEDS_FIELDS.to_owned());
    }
    let url = server
        .join("/api/v4/posts")
        .map_err(|_| SERVER_UNREACHABLE.to_owned())?;
    let body = serde_json::json!({ "channel_id": post.channel_id, "message": post.message });
    let sent = client
        .post(url)
        .header(AUTHORIZATION, format!("Bearer {}", post.token))
        .header(CONTENT_TYPE, "application/json")
        .timeout(timeout)
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| SERVER_UNREACHABLE.to_owned())?;
    let status = sent.status();
    let body = if status.is_success() {
        String::new()
    } else {
        refusal_body(sent).await
    };
    Ok(MattermostReply {
        status: status.as_u16(),
        body,
    })
}

/// Extracts only Mattermost's structured JSON `message` field from a refusal body,
/// never echoing raw upstream HTML or arbitrary error bodies back to the page.
async fn refusal_body(mut reply: reqwest::Response) -> String {
    let mut bytes: Vec<u8> = Vec::new();
    while bytes.len() < ERROR_BODY_BYTES {
        match reply.chunk().await {
            Ok(Some(chunk)) => {
                let room = ERROR_BODY_BYTES - bytes.len();
                bytes.extend_from_slice(&chunk[..chunk.len().min(room)]);
            }
            _ => break,
        }
    }
    let Ok(serde_json::Value::Object(map)) = serde_json::from_slice::<serde_json::Value>(&bytes)
    else {
        return String::new();
    };
    let Some(message) = map.get("message").and_then(serde_json::Value::as_str) else {
        return String::new();
    };
    message
        .chars()
        .filter(|c| !c.is_control() || *c == ' ')
        .take(REPLY_CHARS)
        .collect::<String>()
        .trim()
        .to_owned()
}

static MATTERMOST_CLIENT: OnceLock<Result<reqwest::Client, ()>> = OnceLock::new();

fn shared_post_client() -> Result<&'static reqwest::Client, String> {
    MATTERMOST_CLIENT
        .get_or_init(|| post_client().map_err(|_| ()))
        .as_ref()
        .map_err(|()| SERVER_UNREACHABLE.to_owned())
}

/// Builds the HTTP client for Mattermost requests with redirects explicitly disabled so Bearer
/// tokens are never forwarded across redirect hops, and with a custom DNS resolver that blocks
/// link-local, cloud metadata, unspecified, multicast, and broadcast addresses after resolution.
///
/// # Errors
/// When reqwest cannot build the client (TLS backend failed to load).
pub fn post_client() -> Result<reqwest::Client, reqwest::Error> {
    crate::tls::with_roots(reqwest::Client::builder())
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(MattermostResolver))
        .connect_timeout(CHECK_TIMEOUT)
        .read_timeout(POST_TIMEOUT)
        .build()
}

/// Opens the Mattermost sign-in window and answers the session token, or null if it was closed.
///
/// # Errors
/// The message the page shows; see `mattermost_sign_in_with`.
#[tauri::command]
#[specta::specta]
pub async fn mattermost_sign_in(
    app: tauri::AppHandle,
    server_url: String,
) -> Result<Option<String>, ShellError> {
    mattermost_sign_in_with(&app, server_url)
        .await
        .map_err(ShellError::from)
}

/// Sends one Mattermost post from the shell.
///
/// # Errors
/// The message the page shows; see `post_with`.
#[tauri::command]
#[specta::specta]
pub async fn mattermost_post(post: MattermostPost) -> Result<MattermostReply, ShellError> {
    let client = shared_post_client().map_err(ShellError::from)?;
    post_with(client, &post, POST_TIMEOUT)
        .await
        .map_err(ShellError::from)
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    fn addr(ip: &str) -> SocketAddr {
        SocketAddr::new(ip.parse::<IpAddr>().unwrap(), 443)
    }

    #[test]
    fn dns_filter_blocks_metadata_link_local_and_unspecified_ips() {
        for blocked in [
            "169.254.169.254",
            "100.100.100.200",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "fe80::1",
            "fd00:ec2::254",
            "::169.254.169.254",
            "::ffff:169.254.169.254",
            "::100.100.100.200",
            "::ffff:100.100.100.200",
            "::",
            "ff02::1",
        ] {
            assert!(
                filter_resolved_addrs("evil.example", [addr(blocked)]).is_err(),
                "{blocked} must be blocked after DNS resolution"
            );
        }
    }

    #[test]
    fn dns_filter_allows_self_hosted_lan_and_loopback_and_strips_blocked_entries() {
        for allowed in [
            "192.168.1.50",
            "10.0.0.5",
            "127.0.0.1",
            "::1",
            "fd12:3456::1",
        ] {
            let got = filter_resolved_addrs("mm.internal", [addr(allowed)]).unwrap();
            assert_eq!(got, vec![addr(allowed)], "{allowed} must be allowed");
        }
        let mixed = filter_resolved_addrs(
            "mm.local",
            [
                addr("fe80::1"),
                addr("169.254.169.254"),
                addr("192.168.1.50"),
            ],
        )
        .unwrap();
        assert_eq!(mixed, vec![addr("192.168.1.50")]);
    }
}
