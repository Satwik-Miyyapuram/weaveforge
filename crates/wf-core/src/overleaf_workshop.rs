//! Overleaf Workshop rules: request body checks, error redaction, project page meta and CDN URLs.

use std::sync::LazyLock;

use serde::Serialize;
use serde_json::Value;

/// Message for a missing or malformed session id.
pub const SESSION_ID_INVALID: &str =
    "A valid Overleaf session id is required. Sign in to Overleaf first.";
/// Message for a body that is neither an object nor an array.
pub const BODY_REQUIRED: &str = "A JSON body is required.";
/// Message for a missing or malformed project id.
pub const PROJECT_ID_INVALID: &str = "A valid Overleaf project id is required.";
/// Message for a root `.tex` path that is not text.
pub const ROOT_INVALID: &str = "The root .tex file must be a text path.";

/// Replacement for a secret in error text.
const REDACTED: &str = "[redacted]";
/// Replacement for a URL that does not parse.
const REDACTED_URL: &str = "[redacted-url]";
/// Longest error text kept, in characters.
const MAX_ERROR_CHARS: usize = 500;

/// Validated Workshop request body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkshopRequest {
    /// Overleaf session id, as sent.
    pub session_id: String,
    /// Overleaf project id, ASCII alphanumeric.
    pub project_id: String,
    /// Root `.tex` path, trimmed. `None` lets Overleaf use the project's main document.
    pub root_resource_path: Option<String>,
}

/// Overleaf user and CSRF values scraped from the project page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverleafMeta {
    /// Content of `ol-user_id`.
    pub user_id: String,
    /// Content of `ol-usersEmail`, empty when absent.
    pub user_email: String,
    /// Content of `ol-csrfToken`.
    pub csrf_token: String,
}

/// Validates a Workshop request body. Checks run in order: body, session, project, root.
pub fn read_workshop_request(body: &Value) -> Result<WorkshopRequest, &'static str> {
    if !(body.is_object() || body.is_array()) {
        return Err(BODY_REQUIRED);
    }
    let session_id = session_id_field(body).ok_or(SESSION_ID_INVALID)?;
    let project_id = match body.get("projectId").and_then(Value::as_str) {
        Some(id) if is_project_id(id) => id.to_owned(),
        _ => return Err(PROJECT_ID_INVALID),
    };
    let root = match body.get("rootResourcePath") {
        None | Some(Value::Null) => None,
        Some(Value::String(root)) => Some(root.trim()).filter(|root| !root.is_empty()),
        Some(_) => return Err(ROOT_INVALID),
    };
    Ok(WorkshopRequest {
        session_id,
        project_id,
        root_resource_path: root.map(str::to_owned),
    })
}

/// Validates a body that carries only a session id.
pub fn read_workshop_session_id(body: &Value) -> Result<String, &'static str> {
    session_id_field(body).ok_or(SESSION_ID_INVALID)
}

/// Removes the secret and credentials from URLs in an error, then keeps the first 500 characters.
#[must_use]
pub fn safe_overleaf_error(raw: &str, secret: Option<&str>) -> String {
    let unsecret = match secret {
        Some(token) if !token.is_empty() => raw.replace(token, REDACTED),
        _ => raw.to_owned(),
    };
    redact_urls(&unsecret)
        .chars()
        .take(MAX_ERROR_CHARS)
        .collect()
}

/// Reads the user id, email and CSRF token from the project page. `None` unless user id and CSRF match.
#[must_use]
pub fn parse_overleaf_meta(html: &str) -> Option<OverleafMeta> {
    let user_id = meta_content(html, "ol-user_id")?;
    let csrf_token = meta_content(html, "ol-csrfToken")?;
    let user_email = meta_content(html, "ol-usersEmail").unwrap_or_default();
    Some(OverleafMeta {
        user_id,
        user_email,
        csrf_token,
    })
}

/// Percent-encodes like JS `encodeURIComponent`.
#[must_use]
pub fn encode_uri_component(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for &byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push('%');
            out.push(char::from(HEX[usize::from(byte >> 4)]));
            out.push(char::from(HEX[usize::from(byte & 0x0F)]));
        }
    }
    out
}

/// CDN URL for a compiled PDF, with the same slash trimming and query as the TypeScript.
#[must_use]
pub fn cdn_pdf_url(domain: &str, url: &str, group: &str, server: &str) -> String {
    format!(
        "{}/{}?compileGroup={}&clsiserverid={}&enable_pdf_caching=true",
        domain.trim_end_matches('/'),
        url.trim_start_matches('/'),
        encode_uri_component(group),
        encode_uri_component(server),
    )
}

/// PDF hosts allowed for each Overleaf host, besides the Overleaf host itself.
const PDF_HOSTS: &[(&str, &[&str])] = &[
    ("www.overleaf.com", &["compiles.overleafusercontent.com"]),
    ("overleaf.com", &["compiles.overleafusercontent.com"]),
];

/// True when `domain` (Overleaf's `pdfDownloadDomain`) may be fetched for the Overleaf at `base`.
///
/// Fails closed: the domain must be a bare origin, either the same origin as `base` or
/// `https` on the default port with a host listed for an `https` base host.
#[must_use]
pub fn pdf_domain_allowed(domain: &str, base: &str) -> bool {
    let (Ok(domain), Ok(base)) = (url::Url::parse(domain), url::Url::parse(base)) else {
        return false;
    };
    let bare = domain.username().is_empty()
        && domain.password().is_none()
        && domain.query().is_none()
        && domain.fragment().is_none()
        && domain.path() == "/";
    if !bare {
        return false;
    }
    if domain.origin().is_tuple() && domain.origin() == base.origin() {
        return true;
    }
    if domain.scheme() != "https" || base.scheme() != "https" || domain.port().is_some() {
        return false;
    }
    let (Some(host), Some(base_host)) = (domain.host_str(), base.host_str()) else {
        return false;
    };
    PDF_HOSTS
        .iter()
        .any(|(site, hosts)| *site == base_host && hosts.contains(&host))
}
/// Session id as a string when `body.sessionId` passes [`is_session_id`].
fn session_id_field(body: &Value) -> Option<String> {
    body.get("sessionId")
        .and_then(Value::as_str)
        .filter(|id| is_session_id(id))
        .map(str::to_owned)
}

/// Start of a sealed session token: `wst1.<iv>.<ciphertext>`, both parts base64url.
pub const SEALED_SESSION_PREFIX: &str = "wst1.";
/// Longest sealed session token accepted, in bytes.
pub const SEALED_SESSION_MAX_LEN: usize = 16 * 1024;

/// A sealed session token, or a stored-session UUID while those phase out.
#[must_use]
pub fn is_session_id(id: &str) -> bool {
    is_uuid(id) || is_sealed_session_token(id)
}

/// `wst1.` then two non-empty base64url parts split by one `.`, at most
/// `SEALED_SESSION_MAX_LEN` bytes. Shape only: the relay opens and checks the token.
fn is_sealed_session_token(id: &str) -> bool {
    id.len() <= SEALED_SESSION_MAX_LEN
        && id
            .strip_prefix(SEALED_SESSION_PREFIX)
            .and_then(|rest| rest.split_once('.'))
            .is_some_and(|(iv, sealed)| is_base64url(iv) && is_base64url(sealed))
}

/// Non-empty unpadded base64url text.
fn is_base64url(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// UUID shape, case-insensitive hex, no surrounding whitespace.
fn is_uuid(id: &str) -> bool {
    let bytes = id.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// One Workshop project, as the projects route lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WorkshopProject {
    /// Overleaf project id.
    pub id: String,
    /// Project name, as Overleaf returns it.
    pub name: String,
}

/// Project list from a projects-route body, in the route's order. Entries without a non-empty
/// string `id` or a string `name` are dropped. `None` when `projects` is missing or not an array.
#[must_use]
pub fn workshop_projects(body: &Value) -> Option<Vec<WorkshopProject>> {
    let projects = body.get("projects")?.as_array()?;
    Some(
        projects
            .iter()
            .filter_map(|project| {
                let id = project.get("id")?.as_str().filter(|id| !id.is_empty())?;
                let name = project.get("name")?.as_str()?;
                Some(WorkshopProject {
                    id: id.to_owned(),
                    name: name.to_owned(),
                })
            })
            .collect(),
    )
}

/// Non-empty ASCII alphanumeric project id.
fn is_project_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

static META_CONTENT: LazyLock<Option<regex_lite::Regex>> =
    LazyLock::new(|| regex_lite::Regex::new(r#"<meta\s+name="([^"]+)"\s+content="([^"]*)">"#).ok());

/// Captured content of `<meta name="{name}" content="...">`.
fn meta_content(html: &str, name: &str) -> Option<String> {
    let re = META_CONTENT.as_ref()?;
    for caps in re.captures_iter(html) {
        if caps.get(1).is_some_and(|m| m.as_str() == name) {
            return caps.get(2).map(|m| m.as_str().to_owned());
        }
    }
    None
}

/// Replaces every `https?://` run of non-space characters with its credential-free form.
fn redact_urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = find_url_start(rest) {
        let (before, from) = rest.split_at(start);
        out.push_str(before);
        let end = from.find(is_js_space).unwrap_or(from.len());
        out.push_str(&redact_url(&from[..end]));
        rest = &from[end..];
    }
    out.push_str(rest);
    out
}

/// Byte index of the first URL start followed by a non-space character.
fn find_url_start(text: &str) -> Option<usize> {
    text.char_indices().find_map(|(i, _)| {
        let tail = text.get(i..)?;
        let scheme_len = if starts_with_ci(tail, "https://") {
            8
        } else if starts_with_ci(tail, "http://") {
            7
        } else {
            return None;
        };
        let next = tail.get(scheme_len..)?.chars().next()?;
        (!is_js_space(next)).then_some(i)
    })
}

/// Case-insensitive ASCII prefix test.
fn starts_with_ci(text: &str, prefix: &str) -> bool {
    text.get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

/// Whitespace as JS `\s` sees it, so the scan matches the TypeScript regex.
fn is_js_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// URL with username and password removed, or the redacted marker when it does not parse.
fn redact_url(candidate: &str) -> String {
    match url::Url::parse(candidate) {
        Ok(mut parsed) => {
            let _user = parsed.set_username("");
            let _password = parsed.set_password(None);
            parsed.to_string()
        }
        Err(_) => REDACTED_URL.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SESSION: &str = "0b7e1d2a-3c4f-4e5a-8b6c-7d8e9f0a1b2c";

    // it: a success without a valid session id is an error, not a session
    #[test]
    fn session_id_must_be_uuid_shape() {
        assert!(is_session_id(SESSION));
        assert!(is_session_id(&SESSION.to_uppercase()));
        assert!(!is_session_id(""));
        assert!(!is_session_id("0b7e1d2a-3c4f-4e5a-8b6c-7d8e9f0a1b2"));
        assert!(!is_session_id(&format!("{SESSION}\n")));
        assert!(!is_session_id(&format!(" {SESSION}")));
        assert!(!is_session_id("0b7e1d2a-3c4f-4e5a-8b6c-7d8e9f0a1b2g"));
    }

    // it: a sealed session token is a session id too, while the stored-row UUIDs phase out
    #[test]
    fn sealed_session_token_shape_is_a_session_id() {
        assert!(is_session_id("wst1.AbC-_0.xyZ_-9"));
        assert!(is_session_id(&format!(
            "{SEALED_SESSION_PREFIX}{}.{}",
            "a".repeat(16),
            "b".repeat(64)
        )));
        assert!(!is_session_id("wst1."));
        assert!(!is_session_id("wst1.abc"));
        assert!(!is_session_id("wst1..abc"));
        assert!(!is_session_id("wst1.abc."));
        assert!(!is_session_id("wst1.abc.def.ghi"));
        assert!(!is_session_id("wst1.ab+c.def"));
        assert!(!is_session_id("wst1.abc.de=f"));
        assert!(!is_session_id("wst1.abc.de f"));
        assert!(!is_session_id(" wst1.abc.def"));
        assert!(!is_session_id("wst1.abc.def\n"));
        assert!(!is_session_id("WST1.abc.def"));
        assert!(!is_session_id("wst2.abc.def"));
    }

    // it: an over-long token is rejected before anything decodes it
    #[test]
    fn sealed_session_token_length_is_capped() {
        let fits = format!(
            "{SEALED_SESSION_PREFIX}a.{}",
            "b".repeat(SEALED_SESSION_MAX_LEN - SEALED_SESSION_PREFIX.len() - 2)
        );
        assert_eq!(fits.len(), SEALED_SESSION_MAX_LEN);
        assert!(is_session_id(&fits));
        assert!(!is_session_id(&format!("{fits}b")));
    }

    // it: request bodies carrying a sealed token parse like ones carrying a UUID
    #[test]
    fn workshop_session_id_reads_a_sealed_token() {
        let token = "wst1.aXY.Y2lwaGVy";
        assert_eq!(
            read_workshop_session_id(&json!({"sessionId": token})),
            Ok(token.to_owned())
        );
    }

    // it: projects drops malformed entries instead of rendering them
    #[test]
    fn workshop_projects_drops_malformed_entries() {
        let body = json!({"projects": [
            {"id": "p1", "name": "Thesis"},
            {"id": "", "name": "No id"},
            {"name": "Missing id"},
            {"id": 7, "name": "Numeric id"},
            {"id": "p2"},
            {"id": "p3", "name": 5},
            null,
            "text",
            {"id": "p4", "name": "Paper", "extra": true},
        ]});
        assert_eq!(
            workshop_projects(&body),
            Some(vec![
                WorkshopProject {
                    id: "p1".into(),
                    name: "Thesis".into()
                },
                WorkshopProject {
                    id: "p4".into(),
                    name: "Paper".into()
                },
            ]),
        );
    }

    // it: an empty project list is a success with no projects
    #[test]
    fn workshop_projects_empty_array_is_some_empty() {
        assert_eq!(workshop_projects(&json!({"projects": []})), Some(vec![]));
    }

    // it: a body without a projects array is an error
    #[test]
    fn workshop_projects_without_array_is_none() {
        assert_eq!(workshop_projects(&json!({})), None);
        assert_eq!(workshop_projects(&json!({"projects": null})), None);
        assert_eq!(
            workshop_projects(&json!({"projects": {"id": "p1", "name": "x"}})),
            None
        );
    }

    // it: projects POSTs the session id and returns id/name pairs sorted by name (the sort stays TS)
    #[test]
    fn workshop_projects_keeps_route_order() {
        let body =
            json!({"projects": [{"id": "b", "name": "Zebra"}, {"id": "a", "name": "Apple"}]});
        let names: Vec<String> = workshop_projects(&body)
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, vec!["Zebra", "Apple"]);
    }
}
