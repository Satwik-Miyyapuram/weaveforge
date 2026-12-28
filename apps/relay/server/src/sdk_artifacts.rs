//! `POST /api/sdk/artifacts`: an experiment artifact uploaded by the Python SDK.
//! Ported from apps/web/src/app/api/sdk/artifacts/{route.ts,artifact-request.ts}.

use std::sync::Arc;

use axum::body::to_bytes;
use axum::extract::{Request, State};
use axum::http::HeaderMap;
use axum::http::header::{CONTENT_LENGTH, CONTENT_TYPE};
use axum::response::Response;
use base64::Engine as _;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use serde::Deserialize;
use serde_json::{Value, json};
use wf_core::storage::blob_access::{MAX_BLOB_BYTES, base64_byte_length, is_safe_segment};

use crate::routes::AppState;
use crate::safe_error::{SERVER_FAULT, transport_log_line};
use crate::sdk::{bad_json, error_response, json_response, parse_body, user_db};
use crate::sdk_inbox;

/// Largest JSON body: base64 of the blob limit plus a margin (`MAX_BODY_BYTES` in TS).
pub const ARTIFACT_BODY_LIMIT: usize = 34_956_630;

const CONTENT_TYPE_DEFAULT: &str = "application/octet-stream";
const MISSING: &str = "Body must include experimentId, name, dataBase64.";
const BAD_EXPERIMENT_ID: &str = "experimentId must be a plain identifier with no path separators.";
const BAD_NAME: &str = "name must be 1-128 characters of letters, digits, dot, dash or underscore, with no path separators.";
const DATA_NOT_STRING: &str = "dataBase64 must be a string.";
const DECODED_EMPTY: &str = "dataBase64 decoded to no bytes.";
const TOO_LARGE_REQUEST: &str = "Request body exceeds 33 MB.";
const TOO_LARGE_ARTIFACT: &str = "Artifact exceeds the 25 MB limit.";
const INBOX_NOT_JSON: &str =
    "Artifact files are not accepted while the inbox is on; send JSON metadata.";

/// A validated upload: the path segments, the content type and the decoded bytes.
struct Artifact {
    experiment_id: String,
    name: String,
    content_type: String,
    bytes: Vec<u8>,
}

/// `POST /api/sdk/artifacts`: store the artifact under the caller's folder and answer its path.
pub async fn artifacts_post(State(state): State<Arc<AppState>>, request: Request) -> Response {
    let who = match crate::sdk::caller(&state, request.headers()).await {
        Ok(who) => who,
        Err(response) => return response,
    };
    // With the inbox on, only JSON metadata is queued; file uploads are refused.
    let inbox = sdk_inbox::enabled();
    if inbox && !is_json(request.headers()) {
        return error_response(415, INBOX_NOT_JSON);
    }
    // Before buffering, so an oversized body is refused on its declared length.
    if exceeds_declared_limit(request.headers()) {
        return error_response(413, TOO_LARGE_REQUEST);
    }
    let Ok(bytes) = to_bytes(request.into_body(), ARTIFACT_BODY_LIMIT).await else {
        return error_response(413, TOO_LARGE_REQUEST);
    };
    if inbox {
        let db = user_db(&state, &who);
        return sdk_inbox::enqueue(&db, "artifacts", parse_body(&bytes)).await;
    }
    let Some(payload) = parse_payload(&bytes) else {
        return bad_json();
    };
    // Release the raw ~35 MB request buffer before base64 decoding.
    drop(bytes);
    let artifact = match parse_artifact(payload) {
        Ok(artifact) => artifact,
        Err((status, message)) => return error_response(status, message),
    };
    let path = format!(
        "{}/{}/{}",
        who.user_id, artifact.experiment_id, artifact.name
    );
    let stored = store(
        &state,
        &who.access_token,
        &path,
        &artifact.content_type,
        artifact.bytes,
    )
    .await;
    if !stored {
        return error_response(500, SERVER_FAULT);
    }
    // A path has no expiry; the reader mints a short-lived URL when it needs one.
    json_response(200, &json!({"path": path, "url": path}))
}

/// Whether the request declares `application/json` (parameters ignored).
fn is_json(headers: &HeaderMap) -> bool {
    headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|media| media.trim().eq_ignore_ascii_case("application/json"))
}

/// Whether the declared `Content-Length` is already over the body limit.
fn exceeds_declared_limit(headers: &HeaderMap) -> bool {
    let limit = u64::try_from(ARTIFACT_BODY_LIMIT).unwrap_or(u64::MAX);
    headers
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .is_some_and(|declared| declared > limit)
}

/// Typed JSON body deserialization: avoids building a full `serde_json::Value` tree
/// around the ~35 MB `dataBase64` string, and ignores unknown fields without allocating.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArtifactPayload {
    experiment_id: Option<Value>,
    name: Option<Value>,
    content_type: Option<Value>,
    data_base64: Option<DataField>,
}

/// Distinguishes a string `dataBase64` from missing/falsy vs non-string values
/// without allocating a `Value` wrapper around the base64 payload.
enum DataField {
    Text(String),
    Falsy,
    NonString,
}

struct DataVisitor;

impl<'de> serde::de::Visitor<'de> for DataVisitor {
    type Value = DataField;

    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("any JSON value")
    }

    fn visit_str<E: serde::de::Error>(self, v: &str) -> Result<Self::Value, E> {
        Ok(if v.is_empty() {
            DataField::Falsy
        } else {
            DataField::Text(v.to_owned())
        })
    }

    fn visit_string<E: serde::de::Error>(self, v: String) -> Result<Self::Value, E> {
        Ok(if v.is_empty() {
            DataField::Falsy
        } else {
            DataField::Text(v)
        })
    }

    fn visit_bool<E: serde::de::Error>(self, v: bool) -> Result<Self::Value, E> {
        Ok(if v {
            DataField::NonString
        } else {
            DataField::Falsy
        })
    }

    fn visit_i64<E: serde::de::Error>(self, v: i64) -> Result<Self::Value, E> {
        Ok(if v == 0 {
            DataField::Falsy
        } else {
            DataField::NonString
        })
    }

    fn visit_u64<E: serde::de::Error>(self, v: u64) -> Result<Self::Value, E> {
        Ok(if v == 0 {
            DataField::Falsy
        } else {
            DataField::NonString
        })
    }

    fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Self::Value, E> {
        Ok(if v == 0.0 {
            DataField::Falsy
        } else {
            DataField::NonString
        })
    }

    fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        Ok(DataField::Falsy)
    }

    fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
        Ok(DataField::Falsy)
    }

    fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        while seq.next_element::<serde::de::IgnoredAny>()?.is_some() {}
        Ok(DataField::NonString)
    }

    fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        while map
            .next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?
            .is_some()
        {}
        Ok(DataField::NonString)
    }
}

impl<'de> Deserialize<'de> for DataField {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(DataVisitor)
    }
}

/// Parses the JSON body directly into `ArtifactPayload`; valid JSON arrays
/// read as empty fields, and JSON primitives/null are refused as invalid body
/// (matching `sdk::parse_body`).
fn parse_payload(bytes: &[u8]) -> Option<ArtifactPayload> {
    let first = bytes.iter().copied().find(|b| !b.is_ascii_whitespace())?;
    match first {
        b'{' => serde_json::from_slice::<ArtifactPayload>(bytes).ok(),
        b'[' => serde_json::from_slice::<serde::de::IgnoredAny>(bytes)
            .ok()
            .map(|_| ArtifactPayload::default()),
        _ => None,
    }
}

/// Checks the fields in the TS order; the status and message of the first refusal.
fn parse_artifact(payload: ArtifactPayload) -> Result<Artifact, (u16, &'static str)> {
    let data_missing = matches!(payload.data_base64, None | Some(DataField::Falsy));
    if is_missing(payload.experiment_id.as_ref())
        || is_missing(payload.name.as_ref())
        || data_missing
    {
        return Err((400, MISSING));
    }
    let experiment_id = match payload.experiment_id.as_ref().and_then(Value::as_str) {
        Some(id) if is_safe_segment(id) => id.to_owned(),
        _ => return Err((400, BAD_EXPERIMENT_ID)),
    };
    let name = match payload.name.as_ref().and_then(Value::as_str) {
        Some(name) if is_safe_segment(name) => name.to_owned(),
        _ => return Err((400, BAD_NAME)),
    };
    let Some(DataField::Text(data)) = payload.data_base64 else {
        return Err((400, DATA_NOT_STRING));
    };
    if base64_byte_length(&data) > MAX_BLOB_BYTES {
        return Err((413, TOO_LARGE_ARTIFACT));
    }
    let bytes = decode_base64(&data).ok_or((400, "dataBase64 must be valid base64."))?;
    drop(data);
    // Re-checked after decoding: the estimate above assumes well-formed base64.
    if u64::try_from(bytes.len()).unwrap_or(u64::MAX) > MAX_BLOB_BYTES {
        return Err((413, TOO_LARGE_ARTIFACT));
    }
    if bytes.is_empty() {
        return Err((400, DECODED_EMPTY));
    }
    Ok(Artifact {
        experiment_id,
        name,
        content_type: content_type(payload.content_type.as_ref()),
        bytes,
    })
}

/// JS truthiness for a JSON field: absent, null, false, 0 and "" all count as missing.
fn is_missing(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => true,
        Some(Value::Bool(flag)) => !flag,
        Some(Value::Number(number)) => number.as_f64() == Some(0.0),
        Some(Value::String(text)) => text.is_empty(),
        Some(_) => false,
    }
}

/// The `contentType` field when it is a well-formed type a browser will not run, else the
/// default type. A signed URL serves the blob inline, so html, svg, xml or script would
/// be a stored XSS on the storage origin (F97-P2-3).
fn content_type(value: Option<&Value>) -> String {
    match value.and_then(Value::as_str) {
        Some(ct) if is_inert_type(ct) => ct.trim().to_owned(),
        _ => CONTENT_TYPE_DEFAULT.to_owned(),
    }
}

/// Whether `value` is a plain `type/subtype` (parameters allowed) that no browser renders
/// as a document or runs as script.
pub(crate) fn is_inert_type(value: &str) -> bool {
    let essence = value.split(';').next().unwrap_or_default().trim();
    let token = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$&-^_.+".contains(&b))
    };
    let well_formed = essence
        .split_once('/')
        .is_some_and(|(kind, sub)| token(kind) && token(sub))
        && value.bytes().all(|b| (0x20..0x7f).contains(&b));
    let lower = essence.to_ascii_lowercase();
    let active = ["html", "xml", "svg", "script", "xsl"]
        .iter()
        .any(|word| lower.contains(word))
        || lower.starts_with("multipart/");
    well_formed && !active
}

/// Decodes base64 in 64 KiB chunks (no full-payload filtered copy), matching Node's
/// `Buffer.from(s, "base64")`: stops at `=`, skips characters outside the alphabet,
/// and accepts the URL-safe alphabet too.
fn decode_base64(data: &str) -> Option<Vec<u8>> {
    const CHUNK_CAP: usize = 64 * 1024;
    let engine = GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        GeneralPurposeConfig::new()
            .with_decode_padding_mode(DecodePaddingMode::Indifferent)
            .with_decode_allow_trailing_bits(true),
    );
    let mut out = Vec::with_capacity((data.len() / 4).saturating_mul(3));
    let mut chunk = Vec::with_capacity(CHUNK_CAP);
    for byte in data.bytes() {
        if byte == b'=' {
            break;
        }
        let mapped = match byte {
            b'-' => b'+',
            b'_' => b'/',
            b if b.is_ascii_alphanumeric() || b == b'+' || b == b'/' => b,
            _ => continue,
        };
        chunk.push(mapped);
        if chunk.len() == CHUNK_CAP {
            engine.decode_vec(&chunk, &mut out).ok()?;
            chunk.clear();
        }
    }
    // A lone trailing character carries no whole byte; Node drops it.
    if chunk.len() % 4 == 1 {
        let _ = chunk.pop();
    }
    if !chunk.is_empty() {
        engine.decode_vec(&chunk, &mut out).ok()?;
    }
    Some(out)
}

/// Writes the bytes to the caller's own folder as the caller; `false` when storage refused.
async fn store(
    state: &AppState,
    access_token: &str,
    path: &str,
    content_type: &str,
    bytes: Vec<u8>,
) -> bool {
    let reply = state
        .client
        .post(format!(
            "{}/storage/v1/object/experiment-artifacts/{path}",
            state.config.supabase_url
        ))
        .header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {access_token}"),
        )
        .header("apikey", state.config.anon_key.as_str())
        .header(reqwest::header::CONTENT_TYPE, content_type)
        .header("x-upsert", "true")
        .body(bytes)
        .send()
        .await;
    let response = match reply {
        Ok(response) => response,
        Err(err) => {
            eprintln!("{}", transport_log_line(&err, "sdk-artifacts"));
            return false;
        }
    };
    let status = response.status();
    if status.is_success() {
        return true;
    }
    eprintln!("[sdk-artifacts] upload failed: HTTP {}", status.as_u16());
    false
}
