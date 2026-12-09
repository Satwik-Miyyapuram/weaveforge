//! HTTP routes for co-editing: the socket, seeding, restore, unshare, grants and share links.
#![allow(
    clippy::result_large_err,
    reason = "handlers return an early axum Response as the error"
)]

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::Router;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use wf_core::sync::instant::parse_instant;
use yrs::Update;
use yrs::updates::decoder::Decode;

use crate::auth::{bearer_token, require_session};
use crate::collab::hub::{self, Event, Room};
use crate::collab::links::{link_hash, new_link_token};
use crate::collab::protocol::event_json;
use crate::collab::store::{DocRow, DocStatus, NewGrant, NewLinkGrant};
use crate::collab::update_log::is_safe_item_id;
use crate::collab::ws::ws_handler;
use crate::collab::{Authenticator, BoxFut, CollabState, Permission};
use crate::config::Config;

const SEED_KINDS: [&str; 4] = ["annotations", "canvas", "feed", "note"];
const RESTORE_KINDS: [&str; 3] = ["feed", "annotations", "canvas"];

/// Production Authenticator: wraps `crate::auth::require_session` (session JWT only, `tt_` refused).
pub struct SessionAuth {
    /// The HTTP client used to ask Supabase.
    pub client: reqwest::Client,
    /// Relay settings.
    pub config: Config,
}

impl Authenticator for SessionAuth {
    fn user_for<'a>(&'a self, token: &'a str) -> BoxFut<'a, Option<String>> {
        Box::pin(async move {
            let authorization = format!("Bearer {token}");
            require_session(&self.client, &self.config, Some(authorization.as_str()))
                .await
                .ok()
                .map(|caller| caller.user_id)
        })
    }

    fn expires_at_ms(&self, token: &str) -> Option<i64> {
        Some(jwt_expiry_ms(token))
    }
}

/// The `exp` claim of a session JWT, in Unix ms. Only called on a token Supabase accepted,
/// so the claim is trusted; a token without a readable `exp` counts as expired (fail closed).
fn jwt_expiry_ms(token: &str) -> i64 {
    token
        .split('.')
        .nth(1)
        .and_then(|payload| URL_SAFE_NO_PAD.decode(payload).ok())
        .and_then(|json| serde_json::from_slice::<Value>(&json).ok())
        .and_then(|claims| claims.get("exp").and_then(Value::as_i64))
        .map_or(0, |exp| exp.saturating_mul(1_000))
}

/// All co-editing routes, sharing `state`.
pub fn router(state: Arc<CollabState>) -> Router {
    Router::new()
        .route("/collab/ws/{item_id}", get(ws_handler))
        .route("/shared-docs/{item_id}", post(seed).delete(unshare))
        .route(
            "/shared-docs/{item_id}/state",
            post(restore).get(read_state),
        )
        .route("/grants", post(create_grant).get(list_grants))
        .route("/grants/received", get(list_received_grants))
        .route("/grants/link", post(create_link))
        .route("/links/redeem", post(redeem_link))
        .route("/grants/{id}", delete(revoke_grant))
        .with_state(state)
}

/// Body of `POST /shared-docs/{item_id}`.
#[derive(Deserialize)]
struct SeedBody {
    kind: String,
    format_version: Option<i64>,
    state: Option<String>,
    project_id: Option<String>,
    workspace_id: Option<String>,
}

/// Body of `POST /shared-docs/{item_id}/state`.
#[derive(Deserialize)]
struct RestoreBody {
    kind: String,
    encoding: String,
    state: Value,
}

/// Body of `POST /grants`.
#[derive(Deserialize)]
struct GrantBody {
    scope: String,
    target_id: String,
    grantee_user: String,
    permission: String,
    expires_at: Option<String>,
}

/// The signed-in user, or a 401 reply.
async fn signed_in(state: &CollabState, headers: &HeaderMap) -> Result<String, Response> {
    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let token = bearer_token(authorization).ok_or_else(not_signed_in)?;
    state.auth.user_for(token).await.ok_or_else(not_signed_in)
}

/// The 401 reply for a missing or refused session.
fn not_signed_in() -> Response {
    json_error(StatusCode::UNAUTHORIZED, "Not signed in.")
}

/// A `{ "error": message }` reply with `status`.
fn json_error(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

/// A 400 reply.
fn bad_request(message: &str) -> Response {
    json_error(StatusCode::BAD_REQUEST, message)
}

/// Logs a store failure and answers 500.
fn storage_failed(context: &str, error: &str) -> Response {
    eprintln!("collab {context}: {error}");
    json_error(StatusCode::INTERNAL_SERVER_ERROR, "Storage failed.")
}

/// Loads the document and checks the caller owns it (404 / 403 otherwise).
async fn require_owner(state: &CollabState, item_id: &str, user: &str) -> Result<(), Response> {
    let row = state
        .store
        .load(item_id)
        .await
        .map_err(|error| storage_failed("load", &error))?;
    match row {
        None => Err(json_error(StatusCode::NOT_FOUND, "No such document.")),
        Some(row) if row.owner != user => Err(json_error(
            StatusCode::FORBIDDEN,
            "Only the owner can do that.",
        )),
        Some(_) => Ok(()),
    }
}

/// Checks a seed body and returns the decoded initial state (empty when none).
fn seed_state(body: &SeedBody) -> Result<Vec<u8>, Response> {
    if !SEED_KINDS.contains(&body.kind.as_str()) {
        return Err(bad_request("Unknown kind."));
    }
    if body.format_version.is_some_and(|version| version < 1) {
        return Err(bad_request("format_version must be 1 or more."));
    }
    let text = body.state.as_deref().unwrap_or("");
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let bytes = STANDARD
        .decode(text)
        .map_err(|_| bad_request("state is not base64."))?;
    // Feeds are not co-edited, so their state is not a Yjs update.
    if body.kind != "feed" {
        let _: Update =
            Update::decode_v1(&bytes).map_err(|_| bad_request("state is not a Yjs update."))?;
    }
    Ok(bytes)
}

/// `POST /shared-docs/{item_id}`: the caller becomes the owner; an existing doc is kept.
async fn seed(
    State(state): State<Arc<CollabState>>,
    Path(item_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<SeedBody>,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    if !is_safe_item_id(&item_id) {
        return Err(bad_request("Item id is not a valid document id."));
    }
    let bytes = seed_state(&body)?;
    let row = DocRow {
        item_id,
        owner: user,
        kind: body.kind,
        project_id: body.project_id,
        workspace_id: body.workspace_id,
        epoch: 1,
        format_version: body.format_version.unwrap_or(1),
        state: bytes,
        status: DocStatus::Open,
    };
    state
        .store
        .seed(&row)
        .await
        .map_err(|error| storage_failed("seed", &error))?;
    // Seeding never replaces a row, so the row that now exists decides who may answer.
    let stored = state
        .store
        .load(&row.item_id)
        .await
        .map_err(|error| storage_failed("seed", &error))?;
    match stored {
        Some(doc) if doc.owner != row.owner => Err(json_error(
            StatusCode::CONFLICT,
            "Document is owned by another user.",
        )),
        // A closing doc is being deleted; re-sharing it now would race that delete.
        Some(doc) if doc.status == DocStatus::Closing => {
            Err(json_error(StatusCode::CONFLICT, "Document is closing."))
        }
        Some(_) => Ok(Json(json!({ "ok": true })).into_response()),
        None => Err(storage_failed("seed", "seeded row not found")),
    }
}

/// Marks the open room closing; true when a lease is live (the holder deletes on `lease.final`).
async fn mark_closing(state: &CollabState, room: &Room) -> bool {
    let live = {
        let mut inner = room.inner.lock().await;
        inner.status = DocStatus::Closing;
        inner.lease.live_holder(state.clock.now_ms()).is_some()
    };
    if live {
        room.send(Event::Text(event_json("closing")));
    }
    live
}

/// `DELETE /shared-docs/{item_id}`: unshares now, or once the live lease is released.
async fn unshare(
    State(state): State<Arc<CollabState>>,
    Path(item_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    require_owner(&state, &item_id, &user).await?;
    state
        .store
        .set_status(&item_id, DocStatus::Closing)
        .await
        .map_err(|error| storage_failed("unshare", &error))?;
    // Revoke first, so a guest who reconnects (or re-checks) cannot get in during the close.
    state
        .store
        .revoke_item_grants(&item_id)
        .await
        .map_err(|error| storage_failed("unshare", &error))?;
    let live = match state.hub.get(&item_id) {
        Some(room) => {
            room.send(Event::Recheck);
            mark_closing(&state, &room).await
        }
        None => false,
    };
    if live {
        return Ok((StatusCode::ACCEPTED, Json(json!({ "status": "closing" }))).into_response());
    }
    hub::close_doc(&state, &item_id)
        .await
        .map_err(|error| storage_failed("unshare", &error))?;
    Ok(Json(json!({ "status": "deleted" })).into_response())
}

/// The new state bytes for a restore body; a bad body is a 400.
/// The kind decides the encoding: a feed is JSON, every other kind is a Yjs state.
fn restore_bytes(body: &RestoreBody) -> Result<Vec<u8>, Response> {
    if body.kind == "feed" {
        if body.encoding != "json" {
            return Err(bad_request("Feed state must be json."));
        }
        return serde_json::to_vec(&body.state).map_err(|_| bad_request("Bad state."));
    }
    if body.encoding != "yjs-state" {
        return Err(bad_request("State must be yjs-state."));
    }
    let text = body
        .state
        .as_str()
        .ok_or_else(|| bad_request("State must be base64."))?;
    let bytes = STANDARD
        .decode(text)
        .map_err(|_| bad_request("State is not base64."))?;
    let _: Update =
        Update::decode_v1(&bytes).map_err(|_| bad_request("State is not a Yjs update."))?;
    Ok(bytes)
}

/// `POST /shared-docs/{item_id}/state`: replaces the state and bumps the epoch.
async fn restore(
    State(state): State<Arc<CollabState>>,
    Path(item_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<RestoreBody>,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    require_owner(&state, &item_id, &user).await?;
    if !RESTORE_KINDS.contains(&body.kind.as_str()) {
        return Err(bad_request("Unknown kind."));
    }
    let bytes = restore_bytes(&body)?;
    let epoch = hub::restore(&state, &item_id, &body.kind, &bytes)
        .await
        .map_err(|error| storage_failed("restore", &error))?;
    Ok(Json(json!({ "epoch": epoch })).into_response())
}

/// `GET /shared-docs/{item_id}/state`: a feed's JSON state, for its owner and grantees.
/// Live (Yjs) documents are read over the socket instead (409).
async fn read_state(
    State(state): State<Arc<CollabState>>,
    Path(item_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    let row = state
        .store
        .load(&item_id)
        .await
        .map_err(|error| storage_failed("load", &error))?
        .ok_or_else(|| json_error(StatusCode::NOT_FOUND, "No such document."))?;
    let access = state
        .store
        .access(&item_id, &user)
        .await
        .map_err(|error| storage_failed("access", &error))?;
    if access.is_none() {
        return Err(json_error(
            StatusCode::FORBIDDEN,
            "No access to this document.",
        ));
    }
    if row.kind != "feed" {
        return Err(json_error(
            StatusCode::CONFLICT,
            "Only a feed is read here; open the document live instead.",
        ));
    }
    let value: Value = if row.state.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&row.state)
            .map_err(|error| storage_failed("feed json", &error.to_string()))?
    };
    Ok(Json(json!({ "state": value, "epoch": row.epoch })).into_response())
}

/// Checks a grant body and returns its permission (owner is never granted).
fn grant_permission(body: &GrantBody) -> Result<Permission, Response> {
    if body.grantee_user.is_empty() {
        return Err(bad_request("target_id and grantee_user are required."));
    }
    if !is_uuid(&body.grantee_user) {
        return Err(bad_request("grantee_user must be a user id."));
    }
    grant_terms(
        &body.scope,
        &body.target_id,
        &body.permission,
        body.expires_at.as_deref(),
    )
}

/// Checks what a grant or link covers and returns its permission (owner is never granted).
fn grant_terms(
    scope: &str,
    target_id: &str,
    permission: &str,
    expires_at: Option<&str>,
) -> Result<Permission, Response> {
    if scope != "item" && scope != "project" {
        return Err(bad_request("Unknown scope."));
    }
    if target_id.is_empty() {
        return Err(bad_request("target_id is required."));
    }
    if expires_at.is_some_and(|at| parse_instant(at).is_none() || !day_exists(at)) {
        return Err(bad_request("expires_at must be an RFC 3339 timestamp."));
    }
    Permission::parse(permission)
        .filter(|permission| *permission != Permission::Owner)
        .ok_or_else(|| bad_request("Unknown permission."))
}

/// Body of `POST /grants/link`.
#[derive(Deserialize)]
struct LinkBody {
    scope: String,
    target_id: String,
    permission: String,
    expires_at: Option<String>,
}

/// Body of `POST /links/redeem`.
#[derive(Deserialize)]
struct RedeemBody {
    token: String,
}

/// True for the 8-4-4-4-12 hex form of a UUID (the grantee column is `uuid`).
fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

/// Whether the `YYYY-MM-DD` date at the start of `value` exists. `parse_instant` rolls day 30
/// of February forward, but Postgres refuses that date, so grants check it here.
/// Call only after `parse_instant` accepted `value`, so the digits are known to be there.
fn day_exists(value: &str) -> bool {
    let field =
        |range: std::ops::Range<usize>| value.get(range).and_then(|s| s.parse::<u32>().ok());
    let (Some(year), Some(month), Some(day)) = (field(0..4), field(5..7), field(8..10)) else {
        return false;
    };
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=last).contains(&day)
}

/// `POST /grants`: an item grant needs the caller to own the document.
async fn create_grant(
    State(state): State<Arc<CollabState>>,
    headers: HeaderMap,
    Json(body): Json<GrantBody>,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    let permission = grant_permission(&body)?;
    if body.scope == "item" {
        require_owner(&state, &body.target_id, &user).await?;
    }
    let grant = NewGrant {
        owner: user,
        scope: body.scope,
        target_id: body.target_id,
        grantee_user: body.grantee_user,
        permission,
        expires_at: body.expires_at,
    };
    let row = state
        .store
        .create_grant(&grant)
        .await
        .map_err(|error| storage_failed("grant", &error))?;
    Ok(Json(row).into_response())
}

/// `POST /grants/link`: a share link; the token is returned once and only its hash kept.
async fn create_link(
    State(state): State<Arc<CollabState>>,
    headers: HeaderMap,
    Json(body): Json<LinkBody>,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    let permission = grant_terms(
        &body.scope,
        &body.target_id,
        &body.permission,
        body.expires_at.as_deref(),
    )?;
    if body.scope == "item" {
        require_owner(&state, &body.target_id, &user).await?;
    }
    let token = new_link_token().map_err(|error| storage_failed("link token", &error))?;
    let grant = NewLinkGrant {
        owner: user,
        scope: body.scope,
        target_id: body.target_id,
        link_hash: link_hash(&token),
        permission,
        expires_at: body.expires_at,
    };
    let row = state
        .store
        .create_link_grant(&grant)
        .await
        .map_err(|error| storage_failed("link grant", &error))?;
    Ok(Json(json!({ "grant": row, "token": token })).into_response())
}

/// `POST /links/redeem`: turns a live link into the caller's own grant (one per caller).
/// The owner redeeming their own link gets no grant; they already have the document.
/// Revoking the link stops new redeems; grants already made stay until revoked.
async fn redeem_link(
    State(state): State<Arc<CollabState>>,
    headers: HeaderMap,
    Json(body): Json<RedeemBody>,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    if body.token.is_empty() {
        return Err(bad_request("token is required."));
    }
    let link = state
        .store
        .find_link_grant(&link_hash(&body.token))
        .await
        .map_err(|error| storage_failed("find link", &error))?
        .ok_or_else(|| json_error(StatusCode::NOT_FOUND, "This link is not valid any more."))?;
    let reply = |grant: Value| {
        Json(json!({
            "grant": grant,
            "scope": link.scope,
            "target_id": link.target_id,
            "permission": link.permission,
        }))
        .into_response()
    };
    if link.owner == user {
        return Ok(reply(Value::Null));
    }
    let permission = Permission::parse(&link.permission)
        .ok_or_else(|| storage_failed("redeem", "link has an unknown permission"))?;
    let held = state
        .store
        .list_grants(&link.owner, Some(&link.target_id))
        .await
        .map_err(|error| storage_failed("list grants", &error))?
        .into_iter()
        .find(|g| {
            g.scope == link.scope
                && g.grantee_user.as_deref() == Some(user.as_str())
                && lasts_as_long(g.expires_at.as_deref(), link.expires_at.as_deref())
                && Permission::parse(&g.permission).is_some_and(|held| held >= permission)
        });
    if let Some(held) = held {
        return Ok(reply(json!(held)));
    }
    let grant = NewGrant {
        owner: link.owner.clone(),
        scope: link.scope.clone(),
        target_id: link.target_id.clone(),
        grantee_user: user,
        permission,
        expires_at: link.expires_at.clone(),
    };
    let row = state
        .store
        .create_grant(&grant)
        .await
        .map_err(|error| storage_failed("redeem", &error))?;
    Ok(reply(json!(row)))
}

/// Whether a grant ending at `held` covers a link ending at `link` (None = never ends).
fn lasts_as_long(held: Option<&str>, link: Option<&str>) -> bool {
    match (held, link) {
        (None, _) => true,
        (Some(_), None) => false,
        (Some(held), Some(link)) => match (parse_instant(held), parse_instant(link)) {
            (Some(held), Some(link)) => held >= link,
            _ => held == link,
        },
    }
}

/// `GET /grants?target_id=`: the caller's own grants.
async fn list_grants(
    State(state): State<Arc<CollabState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    let target = query
        .get("target_id")
        .map(String::as_str)
        .filter(|target| !target.is_empty());
    let grants = state
        .store
        .list_grants(&user, target)
        .await
        .map_err(|error| storage_failed("list grants", &error))?;
    // A grantee outside the owner's lab, or in through a link, is not in their directory.
    let mut grantees: Vec<String> = grants
        .iter()
        .filter_map(|g| g.grantee_user.clone())
        .collect();
    grantees.sort();
    grantees.dedup();
    let names = state
        .store
        .profile_names(&grantees)
        .await
        .map_err(|error| storage_failed("list grants", &error))?;
    let grants: Vec<Value> = grants
        .into_iter()
        .map(|g| {
            let grantee_name = g
                .grantee_user
                .as_ref()
                .and_then(|user| names.get(user))
                .cloned();
            let mut row = json!(g);
            row["grantee_name"] = json!(grantee_name);
            row
        })
        .collect();
    Ok(Json(json!({ "grants": grants })).into_response())
}

/// `GET /grants/received`: live grants that name the caller as the recipient.
async fn list_received_grants(
    State(state): State<Arc<CollabState>>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    let grants = state
        .store
        .list_received_grants(&user)
        .await
        .map_err(|error| storage_failed("list received grants", &error))?;
    // The caller may sit outside the sharer's lab and so cannot read their profile.
    let mut owners: Vec<String> = grants.iter().map(|g| g.owner.clone()).collect();
    owners.sort();
    owners.dedup();
    let names = state
        .store
        .profile_names(&owners)
        .await
        .map_err(|error| storage_failed("list received grants", &error))?;
    let grants: Vec<Value> = grants
        .into_iter()
        .map(|g| {
            let owner_name = names.get(&g.owner).cloned();
            let mut row = json!(g);
            row["owner_name"] = json!(owner_name);
            row
        })
        .collect();
    Ok(Json(json!({ "grants": grants })).into_response())
}

/// `DELETE /grants/{id}`: revokes the caller's grant and makes open sockets re-check.
async fn revoke_grant(
    State(state): State<Arc<CollabState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let user = signed_in(&state, &headers).await?;
    if !is_uuid(&id) {
        return Err(bad_request("Unknown grant."));
    }
    let revoked = state
        .store
        .revoke_grant(&user, &id)
        .await
        .map_err(|error| storage_failed("revoke grant", &error))?;
    let Some(target) = revoked else {
        return Err(json_error(StatusCode::NOT_FOUND, "No such grant."));
    };
    // Only the rooms the grant covered need a recheck.
    state.hub.broadcast_affected(&target, &Event::Recheck);
    Ok(Json(json!({ "ok": true })).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jwt(payload: &str) -> String {
        format!("h.{}.s", URL_SAFE_NO_PAD.encode(payload))
    }

    #[test]
    fn expiry_comes_from_the_exp_claim() {
        assert_eq!(
            jwt_expiry_ms(&jwt(r#"{"exp":1700000000}"#)),
            1_700_000_000_000
        );
    }

    #[test]
    fn a_token_without_a_readable_exp_counts_as_expired() {
        assert_eq!(jwt_expiry_ms(&jwt(r#"{"sub":"u"}"#)), 0);
        assert_eq!(jwt_expiry_ms(&jwt(r#"{"exp":"soon"}"#)), 0);
        assert_eq!(jwt_expiry_ms("h.!!!.s"), 0);
        assert_eq!(jwt_expiry_ms("not-a-jwt"), 0);
    }
}
