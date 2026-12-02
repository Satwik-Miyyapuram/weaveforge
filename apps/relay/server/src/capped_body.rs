//! Reading an upstream reply with a size cap, so a broken or hostile upstream
//! cannot make the relay buffer an unbounded body (`.text()` / `.bytes()` read
//! everything).

/// Cap for a JSON or XML reply from an auth, data, tracker or metadata server.
pub(crate) const REPLY_CAP: usize = 1024 * 1024;

/// The whole body of `response`, or `None` when reading fails or the body
/// passes `max` bytes (checked against `Content-Length` first, then while reading).
pub(crate) async fn read_capped(mut response: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    let limit = u64::try_from(max).unwrap_or(u64::MAX);
    if response.content_length().is_some_and(|len| len > limit) {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len().saturating_add(chunk.len()) > max {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::read_capped;

    fn reply(body: &'static str) -> reqwest::Response {
        reqwest::Response::from(axum::http::Response::new(body))
    }

    #[tokio::test]
    async fn a_body_within_the_cap_is_read_whole() {
        assert_eq!(read_capped(reply("abc"), 3).await, Some(b"abc".to_vec()));
        assert_eq!(read_capped(reply(""), 0).await, Some(Vec::new()));
    }

    #[tokio::test]
    async fn a_body_over_the_cap_is_not_read() {
        assert_eq!(read_capped(reply("abcd"), 3).await, None);
    }
}
