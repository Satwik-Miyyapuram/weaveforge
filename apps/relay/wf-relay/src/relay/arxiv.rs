//! Relay: the arXiv Atom feed, served on the `app` scheme. Ported from apps/desktop/src/arxiv-proxy.ts.

use std::time::Duration;

use reqwest::header::{CONTENT_TYPE, USER_AGENT};

use super::shared::{Answer, Refusal, RelayRequest, read_capped, refuse, upstream_failed};

/// Path the page calls.
pub const ARXIV_PROXY_PATH: &str = "/api/arxiv";
/// The arXiv query endpoint.
pub const ARXIV_UPSTREAM: &str = "https://export.arxiv.org/api/query";
/// Longest `id_list`, in UTF-16 units: each id is a result read into memory.
pub const MAX_ID_LIST_CHARS: usize = 4_000;
/// Largest Atom response read from arXiv (8 MiB).
pub const MAX_ARXIV_BYTES: usize = 8 * 1024 * 1024;
/// Time allowed for the upstream fetch.
pub const ARXIV_TIMEOUT: Duration = Duration::from_secs(10);

const USER_AGENT_VALUE: &str = "weaveforge (mailto:noreply@example.com)";
const DEFAULT_CONTENT_TYPE: &str = "application/atom+xml; charset=utf-8";

/// Whether the request is for the arXiv path.
#[must_use]
pub fn is_arxiv_proxy_request(url: &reqwest::Url) -> bool {
    url.path() == ARXIV_PROXY_PATH
}

/// JS `encodeURIComponent`: unreserved ASCII stays, every other byte becomes `%XX`.
#[must_use]
pub fn encode_uri_component(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Longest `search_query`, in UTF-16 units.
pub const MAX_SEARCH_QUERY_CHARS: usize = 512;
/// Maximum `max_results` allowed for arXiv search queries.
pub const MAX_ARXIV_RESULTS: u32 = 50;

/// Answers one arXiv request (`id_list` lookup or `search_query` search).
pub async fn proxy_arxiv(
    client: &reqwest::Client,
    request: &RelayRequest,
    upstream: &str,
    timeout: Duration,
) -> Answer {
    if !request.method.eq_ignore_ascii_case("GET") {
        return Answer::from(refuse(405, "Method not allowed"));
    }
    let id_list = request
        .url
        .query_pairs()
        .find(|(k, _)| k == "id_list")
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.is_empty());
    let search_query = request
        .url
        .query_pairs()
        .find(|(k, _)| k == "search_query")
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.is_empty());

    let query = if let Some(id_list) = id_list {
        if id_list.encode_utf16().count() > MAX_ID_LIST_CHARS {
            let error = format!("id_list must be at most {MAX_ID_LIST_CHARS} characters.");
            return Answer::from(refuse(400, &error));
        }
        format!("id_list={}", encode_uri_component(&id_list))
    } else if let Some(search_query) = search_query {
        if search_query.encode_utf16().count() > MAX_SEARCH_QUERY_CHARS {
            let error =
                format!("search_query must be at most {MAX_SEARCH_QUERY_CHARS} characters.");
            return Answer::from(refuse(400, &error));
        }
        let max_results = request
            .url
            .query_pairs()
            .find(|(k, _)| k == "max_results")
            .and_then(|(_, v)| v.parse::<u32>().ok())
            .unwrap_or(15)
            .clamp(1, MAX_ARXIV_RESULTS);
        let mut q = format!(
            "search_query={}&max_results={max_results}",
            encode_uri_component(&search_query)
        );
        if let Some((_, sort_by)) = request.url.query_pairs().find(|(k, _)| k == "sortBy")
            && matches!(
                sort_by.as_ref(),
                "relevance" | "lastUpdatedDate" | "submittedDate"
            )
        {
            q.push_str(&format!("&sortBy={sort_by}"));
        }
        if let Some((_, sort_order)) = request.url.query_pairs().find(|(k, _)| k == "sortOrder")
            && matches!(sort_order.as_ref(), "ascending" | "descending")
        {
            q.push_str(&format!("&sortOrder={sort_order}"));
        }
        q
    } else {
        return Answer::from(refuse(400, "id_list is required"));
    };

    match fetch_atom(client, &query, upstream, timeout).await {
        Ok(answer) => answer,
        Err(refusal) => Answer::from(refusal),
    }
}

/// Fetches the feed for `query`. Any non-2xx or redirect is a refusal.
async fn fetch_atom(
    client: &reqwest::Client,
    query: &str,
    upstream: &str,
    timeout: Duration,
) -> Result<Answer, Refusal> {
    let target = format!("{upstream}?{query}");
    let response = client
        .get(target)
        .header(USER_AGENT, USER_AGENT_VALUE)
        .timeout(timeout)
        .send()
        .await
        .map_err(|e| fetch_failed(&e))?;
    let status = response.status();
    if status.is_redirection() {
        eprintln!(
            "[proxy:arxiv] Upstream fetch failed: redirect {}",
            status.as_u16()
        );
        return Err(refuse(502, "Upstream fetch failed"));
    }
    if !status.is_success() {
        return Err(refuse(502, &format!("arXiv responded {}", status.as_u16())));
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or(DEFAULT_CONTENT_TYPE)
        .to_string();
    let body = read_capped(response, MAX_ARXIV_BYTES)
        .await
        .map_err(|e| fetch_failed(&e))?
        .ok_or_else(|| refuse(413, "Upstream response too large"))?;
    Ok(Answer {
        status: 200,
        headers: vec![
            ("content-type".to_string(), content_type),
            (
                "content-security-policy".to_string(),
                "default-src 'none'; sandbox".to_string(),
            ),
            ("x-content-type-options".to_string(), "nosniff".to_string()),
        ],
        body,
    })
}

/// The refusal for an upstream fetch that failed or broke off.
fn fetch_failed(error: &reqwest::Error) -> Refusal {
    upstream_failed("arxiv", error, 502, "Upstream fetch failed", &mut |l| {
        eprintln!("{l}");
    })
}
