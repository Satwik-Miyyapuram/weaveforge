//! The Overleaf workshop routes (`/api/overleaf/workshop/*`).
//! Ported from apps/web/src/app/api/overleaf/workshop/*/route.ts.
#![allow(
    clippy::result_large_err,
    reason = "handlers return an early axum Response as the error"
)]

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderMap, Uri};
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use wf_core::overleaf_workshop::{
    SEALED_SESSION_PREFIX, WorkshopRequest, is_session_id, read_workshop_request,
    read_workshop_session_id, safe_overleaf_error,
};

use crate::auth::Caller;
use crate::credential_crypto::{MISSING_KEY, open, seal};
use crate::gotrue::utc_stamp;
use crate::overleaf_api::{Identity, OverleafApi};
use crate::postgrest::eq;
use crate::routes::AppState;
use crate::sdk::{bad_json, caller, error_response, json_response, no_store, query_param, user_db};

const TABLE: &str = "overleaf_workshop_sessions";
/// How long a stored Overleaf session is used after sign-in. The table has no last-used
/// column, so this counts from `created_at`: a day of use, then the client signs in again.
/// The cutoff compares the relay clock with the database's `now()`. Both run on the same
/// host (infra/oci/docker-compose.yml), so any skew is tiny next to a day.
const SESSION_LIFETIME: Duration = Duration::from_secs(24 * 60 * 60);
/// 9999-12-31T23:59:59Z, the last stamp with a four-digit year: no row is newer.
const LAST_STAMP_SECS: u64 = 253_402_300_799;
const COOKIE_REQUIRED: &str = "An Overleaf session cookie is required.";
const NOT_FOUND: &str = "Overleaf session not found. Sign in again.";
const LOGIN_FAILED: &str = "Failed to get User ID.";
const COMPILE_FAILED: &str = "Overleaf compile request failed.";
const SESSION_REQUIRED: &str = "Session id required.";
const COOKIE_TOO_LONG: &str = "The Overleaf session cookie is too long.";
const SEAL_FAILED: &str = "Could not seal the Overleaf session.";
const CLOCK_FAILED: &str = "The server clock is before 1970.";
/// Longest cookie accepted, so its sealed token stays under `SEALED_SESSION_MAX_LEN`.
const MAX_COOKIE_BYTES: usize = 8 * 1024;
/// The `k` claim: keeps other envelopes sealed under the same key from passing as a token.
const TOKEN_KIND: &str = "overleaf-workshop";
const LOAD_FAILED: &str = "Could not load the Overleaf session.";
const REMOVE_FAILED: &str = "Could not remove the Overleaf session.";
const NO_PDF: &str = "The compile produced no PDF.";
const NOT_DOWNLOADED: &str = "The PDF could not be downloaded.";

/// `POST /api/overleaf/workshop/session`: verify a cookie, store it sealed, return an opaque id.
pub async fn session_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let caller = match caller(&state, &headers).await {
        Ok(caller) => caller,
        Err(response) => return response,
    };
    let parsed = match parse_json(&body) {
        Ok(parsed) => parsed,
        Err(response) => return response,
    };
    let cookies = parsed
        .get("cookies")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    if cookies.is_empty() {
        return error_response(400, COOKIE_REQUIRED);
    }
    if cookies.len() > MAX_COOKIE_BYTES {
        return error_response(400, COOKIE_TOO_LONG);
    }
    let api = match api_client(&state) {
        Ok(api) => api,
        Err(response) => return response,
    };
    match sign_in(&api, &cookies).await {
        Ok(Some(_)) => {}
        Ok(None) => return error_response(401, LOGIN_FAILED),
        Err(response) => return response,
    }
    let key = state.settings.credential_key.as_deref();
    let token = match seal_token(&cookies, &caller.user_id, SystemTime::now(), key) {
        Ok(token) => token,
        Err(message) => return safe_failure(&message, Some(&cookies)),
    };
    // Escaped cookie text can still outgrow the shape check every client applies.
    if !is_session_id(&token) {
        return error_response(400, COOKIE_TOO_LONG);
    }
    no_store(json_response(201, &json!({"sessionId": token})))
}

/// The sealed token for `cookies`, bound to `user_id` and valid for `SESSION_LIFETIME`:
/// `wst1.<iv>.<ciphertext>`, the parts of a [`seal`] envelope.
fn seal_token(
    cookies: &str,
    user_id: &str,
    now: SystemTime,
    key: Option<&str>,
) -> Result<String, String> {
    let now = unix_secs(now).ok_or_else(|| CLOCK_FAILED.to_string())?;
    let claims = json!({
        "k": TOKEN_KIND,
        "u": user_id,
        "exp": now.saturating_add(SESSION_LIFETIME.as_secs()),
        "c": cookies,
    });
    let envelope: Value = serde_json::from_str(&seal(&claims.to_string(), key)?)
        .map_err(|_| SEAL_FAILED.to_string())?;
    let part = |name: &str| {
        envelope
            .get(name)
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    match (part("iv"), part("ciphertext")) {
        (Some(iv), Some(sealed)) => Ok(format!("{SEALED_SESSION_PREFIX}{iv}.{sealed}")),
        _ => Err(SEAL_FAILED.to_string()),
    }
}

/// Hard bound on the server-side sealed-token revocation table.
const MAX_REVOKED_TOKENS: usize = 10_000;

/// Server-side revocation set for signed-out `wst1.` sealed tokens: maps
/// `SHA-256(token)` to its Unix expiry second (pruned lazily and hard-capped).
static REVOKED_TOKENS: LazyLock<Mutex<HashMap<[u8; 32], u64>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn token_digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn revoke_token(token: &str, now: SystemTime, exp_secs: Option<u64>) {
    let now_secs = unix_secs(now).unwrap_or(0);
    let max_exp = now_secs.saturating_add(SESSION_LIFETIME.as_secs());
    let exp = exp_secs.map_or(max_exp, |e| e.min(max_exp));
    if exp <= now_secs {
        return;
    }
    let mut map = REVOKED_TOKENS
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let _ = map.insert(token_digest(token), exp);
    prune_revoked_tokens(&mut map, now_secs, MAX_REVOKED_TOKENS);
}

/// Drops expired entries first, then batch-evicts earliest-expiring entries down
/// to 90% of `cap` in O(N) average time so inserts stay amortized O(1).
fn prune_revoked_tokens(map: &mut HashMap<[u8; 32], u64>, now_secs: u64, cap: usize) {
    if map.len() <= cap {
        return;
    }
    map.retain(|_, &mut e| e > now_secs);
    if map.len() <= cap {
        return;
    }
    let target = cap * 9 / 10;
    let count = (map.len() - target).min(map.len());
    let mut entries: Vec<(u64, [u8; 32])> = map.iter().map(|(&k, &v)| (v, k)).collect();
    if count < entries.len() {
        let _ = entries.select_nth_unstable_by_key(count, |(e, _)| *e);
    }
    for (_, k) in entries.into_iter().take(count) {
        let _ = map.remove(&k);
    }
}

fn is_token_revoked(token: &str, now_secs: u64) -> bool {
    let mut map = REVOKED_TOKENS
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let key = token_digest(token);
    match map.get(&key).copied() {
        Some(exp) if exp > now_secs => true,
        Some(_) => {
            let _ = map.remove(&key);
            false
        }
        None => false,
    }
}

/// The cookie inside the caller's sealed `token`. `Ok(None)` when it does not open under `key`,
/// is not a Workshop token, belongs to another user, has expired, was revoked, or claims more
/// than one lifetime ahead. `Err` only when no key is configured.
fn open_token(
    token: &str,
    user_id: &str,
    now: SystemTime,
    key: Option<&str>,
) -> Result<Option<String>, String> {
    if key.is_none() {
        return Err(MISSING_KEY.to_string());
    }
    let Some(now_secs) = unix_secs(now) else {
        return Ok(None);
    };
    if is_token_revoked(token, now_secs) {
        return Ok(None);
    }
    let Some((iv, sealed)) = token
        .strip_prefix(SEALED_SESSION_PREFIX)
        .and_then(|rest| rest.split_once('.'))
    else {
        return Ok(None);
    };
    let envelope = json!({"iv": iv, "ciphertext": sealed}).to_string();
    let Ok(plain) = open(&envelope, key) else {
        return Ok(None);
    };
    let Ok(claims) = serde_json::from_str::<Value>(&plain) else {
        return Ok(None);
    };
    let exp = claims.get("exp").and_then(Value::as_u64).unwrap_or(0);
    let valid = claims.get("k").and_then(Value::as_str) == Some(TOKEN_KIND)
        && claims.get("u").and_then(Value::as_str) == Some(user_id)
        && now_secs < exp
        && exp <= now_secs.saturating_add(SESSION_LIFETIME.as_secs());
    if !valid {
        return Ok(None);
    }
    Ok(claims.get("c").and_then(Value::as_str).map(str::to_owned))
}

/// Extracts `exp` from a caller-owned sealed token for revocation TTL sizing.
fn sealed_token_exp(token: &str, user_id: &str, key: Option<&str>) -> Option<u64> {
    let (iv, sealed) = token.strip_prefix(SEALED_SESSION_PREFIX)?.split_once('.')?;
    let envelope = json!({"iv": iv, "ciphertext": sealed}).to_string();
    let plain = open(&envelope, key).ok()?;
    let claims = serde_json::from_str::<Value>(&plain).ok()?;
    if claims.get("k").and_then(Value::as_str) != Some(TOKEN_KIND)
        || claims.get("u").and_then(Value::as_str) != Some(user_id)
    {
        return None;
    }
    claims.get("exp").and_then(Value::as_u64)
}

/// Seconds since the epoch; `None` for a clock before it.
fn unix_secs(now: SystemTime) -> Option<u64> {
    now.duration_since(UNIX_EPOCH)
        .ok()
        .map(|since| since.as_secs())
}

/// `DELETE /api/overleaf/workshop/session?id=`: forget a stored session or revoke a sealed token.
pub async fn session_delete(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    let caller = match caller(&state, &headers).await {
        Ok(caller) => caller,
        Err(response) => return response,
    };
    let Some(id) = query_param(&uri, "id") else {
        return error_response(400, SESSION_REQUIRED);
    };
    if id.starts_with(SEALED_SESSION_PREFIX) {
        let key = state.settings.credential_key.as_deref();
        if let Some(exp) = sealed_token_exp(&id, &caller.user_id, key) {
            revoke_token(&id, SystemTime::now(), Some(exp));
        }
        return json_response(200, &json!({"ok": true}));
    }
    let query = [("id", eq(&id)), ("user_id", eq(&caller.user_id))];
    match user_db(&state, &caller).delete(TABLE, &query).await {
        Ok(()) => json_response(200, &json!({"ok": true})),
        Err(_) => error_response(502, REMOVE_FAILED),
    }
}

/// `POST /api/overleaf/workshop/projects`: list the caller's Overleaf projects for a session.
pub async fn projects_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let caller = match caller(&state, &headers).await {
        Ok(caller) => caller,
        Err(response) => return response,
    };
    let parsed = match parse_json(&body) {
        Ok(parsed) => parsed,
        Err(response) => return response,
    };
    let session_id = match read_workshop_session_id(&parsed) {
        Ok(session_id) => session_id,
        Err(message) => return error_response(400, message),
    };
    let cookies = match load_cookies(&state, &caller, &session_id).await {
        Ok(Some(cookies)) => cookies,
        Ok(None) => return session_gone(),
        Err(response) => return response,
    };
    let api = match api_client(&state) {
        Ok(api) => api,
        Err(response) => return response,
    };
    let identity = match sign_in(&api, &cookies).await {
        Ok(Some(identity)) => identity,
        Ok(None) => return error_response(502, LOGIN_FAILED),
        Err(response) => return response,
    };
    let listed = match api.user_projects(&identity).await {
        Ok(listed) => listed,
        Err(message) => return error_response(502, &message),
    };
    let projects: Vec<Value> = listed
        .iter()
        .map(|project| copy_fields(project, &["id", "name"]))
        .collect();
    no_store(json_response(200, &json!({"projects": projects})))
}

/// `POST /api/overleaf/workshop/compile`: compile an Overleaf project with a stored session.
pub async fn compile_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let caller = match caller(&state, &headers).await {
        Ok(caller) => caller,
        Err(response) => return response,
    };
    let request = match parse_request(&body) {
        Ok(request) => request,
        Err(response) => return response,
    };
    let cookies = match load_cookies(&state, &caller, &request.session_id).await {
        Ok(Some(cookies)) => cookies,
        Ok(None) => return session_gone(),
        Err(response) => return response,
    };
    match compile_for(&state, &cookies, &request).await {
        Ok((_, _, compiled)) => no_store(json_response(
            200,
            &copy_fields(&compiled, &["status", "outputFiles"]),
        )),
        Err(response) => response,
    }
}

/// `POST /api/overleaf/workshop/pdf`: compile with a stored session and return `output.pdf`.
pub async fn pdf_post(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let caller = match caller(&state, &headers).await {
        Ok(caller) => caller,
        Err(response) => return response,
    };
    let request = match parse_request(&body) {
        Ok(request) => request,
        Err(response) => return response,
    };
    let cookies = match load_cookies(&state, &caller, &request.session_id).await {
        Ok(Some(cookies)) => cookies,
        Ok(None) => return session_gone(),
        Err(response) => return response,
    };
    let (api, identity, compiled) = match compile_for(&state, &cookies, &request).await {
        Ok(signed) => signed,
        Err(response) => return response,
    };
    match download_pdf(&api, &identity, &compiled, &cookies).await {
        Ok(pdf) => (
            [
                (CONTENT_TYPE, "application/pdf"),
                (CACHE_CONTROL, "no-store"),
            ],
            pdf,
        )
            .into_response(),
        Err(response) => response,
    }
}

/// The 401 for a missing or expired session. `expired` tells the client to forget its stored id;
/// a 401 from the app's own sign-in carries no such flag.
fn session_gone() -> Response {
    json_response(401, &json!({"error": NOT_FOUND, "expired": true}))
}

/// Parses a JSON body, or the 400 reply when it is not JSON.
fn parse_json(body: &[u8]) -> Result<Value, Response> {
    serde_json::from_slice::<Value>(body).map_err(|_| bad_json())
}

/// The compile/pdf body, validated; or the 400 reply.
fn parse_request(body: &[u8]) -> Result<WorkshopRequest, Response> {
    let parsed = parse_json(body)?;
    read_workshop_request(&parsed).map_err(|message| error_response(400, message))
}

/// A 502 reply for a failed Overleaf or sealing step, with the cookie and URLs kept out.
fn safe_failure(message: &str, cookies: Option<&str>) -> Response {
    error_response(502, &safe_overleaf_error(message, cookies))
}

/// The Overleaf client for the configured base; the 502 reply when it cannot be built.
fn api_client(state: &AppState) -> Result<OverleafApi, Response> {
    OverleafApi::new(
        &state.settings.overleaf_base,
        state.settings.overleaf_retry_ms,
    )
    .map_err(|message| safe_failure(&message, None))
}

/// The PostgREST filter that keeps sessions made in the last `SESSION_LIFETIME` before `now`.
/// A clock before the epoch keeps nothing (`gt` a far-future stamp): fail closed.
fn session_cutoff(now: SystemTime) -> String {
    let floor = now
        .checked_sub(SESSION_LIFETIME)
        .and_then(|floor| floor.duration_since(UNIX_EPOCH).ok())
        .map_or(LAST_STAMP_SECS, |floor| floor.as_secs());
    format!("gt.{}Z", utc_stamp(floor))
}

/// The decrypted cookie of the caller's session `session_id`: a sealed token, or a stored row
/// while those phase out. `None` when nothing valid matches or the session is older than
/// `SESSION_LIFETIME`.
async fn load_cookies(
    state: &AppState,
    caller: &Caller,
    session_id: &str,
) -> Result<Option<String>, Response> {
    if session_id.starts_with(SEALED_SESSION_PREFIX) {
        let key = state.settings.credential_key.as_deref();
        return open_token(session_id, &caller.user_id, SystemTime::now(), key)
            .map_err(|message| safe_failure(&message, None));
    }
    let query = [
        ("select", "cookie_ciphertext".to_string()),
        ("id", eq(session_id)),
        ("user_id", eq(&caller.user_id)),
        ("created_at", session_cutoff(SystemTime::now())),
    ];
    let rows = user_db(state, caller)
        .select(TABLE, &query)
        .await
        .map_err(|_| error_response(502, LOAD_FAILED))?;
    let Some(envelope) = rows
        .first()
        .and_then(|row| row.get("cookie_ciphertext"))
        .and_then(Value::as_str)
    else {
        return Ok(None);
    };
    open(envelope, state.settings.credential_key.as_deref())
        .map(Some)
        .map_err(|message| safe_failure(&message, None))
}

/// Signs in with `cookies`: the identity, `None` when Overleaf refuses them, or the 502 reply.
async fn sign_in(api: &OverleafApi, cookies: &str) -> Result<Option<Identity>, Response> {
    api.cookies_login(cookies)
        .await
        .map_err(|message| safe_failure(&message, Some(cookies)))
}

/// Signs in and compiles; the client, the identity and the compile object, or the reply to send.
async fn compile_for(
    state: &AppState,
    cookies: &str,
    request: &WorkshopRequest,
) -> Result<(OverleafApi, Identity, Value), Response> {
    let api = api_client(state)?;
    let Some(identity) = sign_in(&api, cookies).await? else {
        return Err(safe_failure(LOGIN_FAILED, Some(cookies)));
    };
    let compiled = api
        .compile(
            &identity,
            &request.project_id,
            request.root_resource_path.as_deref(),
        )
        .await
        .map_err(|message| safe_failure(&message, Some(cookies)))?;
    if !compiled.is_object() {
        return Err(safe_failure(COMPILE_FAILED, Some(cookies)));
    }
    Ok((api, identity, compiled))
}

/// The `output.pdf` bytes of a finished compile, or the 502 reply that says why not.
async fn download_pdf(
    api: &OverleafApi,
    identity: &Identity,
    compiled: &Value,
    cookies: &str,
) -> Result<Vec<u8>, Response> {
    if compiled.get("status").and_then(Value::as_str) != Some("success") {
        let status = compile_status(compiled);
        let message = format!("Compile failed (status {status}).");
        return Err(safe_failure(&message, Some(cookies)));
    }
    let Some(entry) = output_pdf(compiled) else {
        return Err(error_response(502, NO_PDF));
    };
    let url = entry.get("url").and_then(Value::as_str).unwrap_or("");
    let group = compiled
        .get("compileGroup")
        .and_then(Value::as_str)
        .unwrap_or("undefined");
    let server = compiled.get("clsiServerId").and_then(Value::as_str);
    let domain = compiled.get("pdfDownloadDomain").and_then(Value::as_str);
    let pdf = api
        .get_file_from_clsi(identity, url, group, server, domain)
        .await
        .map_err(|message| safe_failure(&message, Some(cookies)))?;
    if pdf.is_empty() {
        return Err(error_response(502, NOT_DOWNLOADED));
    }
    Ok(pdf)
}

/// The compile status for the message: a short word like `failure` or `timedout`,
/// "undefined" when missing, else "unknown" (Overleaf's other text is not echoed).
fn compile_status(compiled: &Value) -> String {
    match compiled.get("status") {
        Some(Value::String(status))
            if status.len() <= 40
                && status
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') =>
        {
            status.clone()
        }
        Some(_) => "unknown".to_string(),
        None => "undefined".to_string(),
    }
}

/// The `output.pdf` entry of a compile's `outputFiles`, when there is one.
fn output_pdf(compiled: &Value) -> Option<&Value> {
    compiled
        .get("outputFiles")?
        .as_array()?
        .iter()
        .find(|file| file.get("path").and_then(Value::as_str) == Some("output.pdf"))
}

/// The keys of `source` that are present, copied into a new object.
fn copy_fields(source: &Value, keys: &[&str]) -> Value {
    let mut out = Map::new();
    for key in keys {
        if let Some(value) = source.get(*key) {
            let _previous = out.insert((*key).to_owned(), value.clone());
        }
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cutoff_is_one_day_before_now() {
        let now = UNIX_EPOCH + Duration::from_secs(1_700_086_400);
        assert_eq!(session_cutoff(now), "gt.2023-11-14T22:13:20Z");
    }

    #[test]
    fn a_clock_before_the_epoch_keeps_no_session() {
        // Less than a day after the epoch: the floor is before it, so nothing is kept.
        let cutoff = session_cutoff(UNIX_EPOCH + Duration::from_secs(60));
        assert_eq!(cutoff, "gt.9999-12-31T23:59:59Z");
    }

    const KEY: Option<&str> = Some("test-key");
    const DAY: u64 = 24 * 60 * 60;

    fn at(secs: u64) -> SystemTime {
        UNIX_EPOCH + Duration::from_secs(secs)
    }

    /// A token sealed from hand-made claims, to reach checks a real token always passes.
    fn token_of(claims: &Value) -> String {
        let envelope: Value =
            serde_json::from_str(&seal(&claims.to_string(), KEY).expect("seal")).expect("json");
        format!(
            "{SEALED_SESSION_PREFIX}{}.{}",
            envelope["iv"].as_str().expect("iv"),
            envelope["ciphertext"].as_str().expect("ciphertext")
        )
    }

    #[test]
    fn a_token_opens_for_its_user_within_a_day() {
        let token = seal_token("sid=1", "user-1", at(1_000_000), KEY).expect("token");
        assert!(is_session_id(&token));
        for now in [1_000_000, 1_000_000 + DAY - 1] {
            assert_eq!(
                open_token(&token, "user-1", at(now), KEY),
                Ok(Some("sid=1".to_owned()))
            );
        }
    }

    #[test]
    fn a_token_is_gone_after_a_day() {
        let token = seal_token("sid=1", "user-1", at(1_000_000), KEY).expect("token");
        assert_eq!(
            open_token(&token, "user-1", at(1_000_000 + DAY), KEY),
            Ok(None)
        );
    }

    #[test]
    fn a_token_is_bound_to_its_user() {
        let token = seal_token("sid=1", "user-1", at(1_000_000), KEY).expect("token");
        assert_eq!(open_token(&token, "user-2", at(1_000_000), KEY), Ok(None));
    }

    #[test]
    fn claims_that_a_real_token_never_has_are_refused() {
        let now = 1_000_000;
        let base = json!({"k": TOKEN_KIND, "u": "user-1", "exp": now + DAY, "c": "sid=1"});
        assert_eq!(
            open_token(&token_of(&base), "user-1", at(now), KEY),
            Ok(Some("sid=1".to_owned()))
        );
        let refused = [
            json!({"u": "user-1", "exp": now + DAY, "c": "sid=1"}),
            json!({"k": "other", "u": "user-1", "exp": now + DAY, "c": "sid=1"}),
            json!({"k": TOKEN_KIND, "exp": now + DAY, "c": "sid=1"}),
            json!({"k": TOKEN_KIND, "u": "user-1", "c": "sid=1"}),
            json!({"k": TOKEN_KIND, "u": "user-1", "exp": "never", "c": "sid=1"}),
            json!({"k": TOKEN_KIND, "u": "user-1", "exp": now + DAY + 1, "c": "sid=1"}),
            json!({"k": TOKEN_KIND, "u": "user-1", "exp": now + DAY}),
            json!({"k": TOKEN_KIND, "u": "user-1", "exp": now + DAY, "c": 5}),
            json!("sid=1"),
        ];
        for claims in refused {
            assert_eq!(
                open_token(&token_of(&claims), "user-1", at(now), KEY),
                Ok(None),
                "{claims}"
            );
        }
    }

    #[test]
    fn a_token_needs_the_key() {
        let token = seal_token("sid=1", "user-1", at(1_000_000), KEY).expect("token");
        assert_eq!(
            open_token(&token, "user-1", at(1_000_000), None),
            Err(MISSING_KEY.to_owned())
        );
        assert_eq!(
            seal_token("sid=1", "user-1", at(1_000_000), None),
            Err(MISSING_KEY.to_owned())
        );
    }

    #[test]
    fn a_clock_before_the_epoch_seals_and_opens_nothing() {
        let before = UNIX_EPOCH - Duration::from_secs(1);
        assert_eq!(
            seal_token("sid=1", "user-1", before, KEY),
            Err(CLOCK_FAILED.to_owned())
        );
        let token = seal_token("sid=1", "user-1", at(1_000_000), KEY).expect("token");
        assert_eq!(open_token(&token, "user-1", before, KEY), Ok(None));
    }

    #[test]
    fn a_revoked_token_is_immediately_refused() {
        let now = at(2_000_000);
        let token = seal_token("sid=revoked-test", "user-1", now, KEY).expect("token");
        assert_eq!(
            open_token(&token, "user-1", now, KEY),
            Ok(Some("sid=revoked-test".to_owned()))
        );
        let exp = sealed_token_exp(&token, "user-1", KEY);
        revoke_token(&token, now, exp);
        assert_eq!(open_token(&token, "user-1", now, KEY), Ok(None));
    }

    #[test]
    fn prune_revoked_tokens_drops_expired_then_batch_evicts_earliest() {
        let mut map = HashMap::new();
        for i in 0u64..101 {
            let _ = map.insert(token_digest(&format!("tok-{i}")), 1_000 + i);
        }
        // None expired yet at now = 900 -> batch evicts down to 90% (90), keeping the latest 90.
        prune_revoked_tokens(&mut map, 900, 100);
        assert_eq!(map.len(), 90);
        assert!(!map.contains_key(&token_digest("tok-0")));
        assert!(!map.contains_key(&token_digest("tok-10")));
        assert!(map.contains_key(&token_digest("tok-100")));
    }
}
