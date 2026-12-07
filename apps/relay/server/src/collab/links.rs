//! Share links (0.9.12): a random token the owner hands out. Only its hash is stored,
//! so the grants table never holds a usable link.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

/// A new link token from OS randomness; fails rather than falling back to a weaker RNG.
pub fn new_link_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Could not generate a secure link.".to_owned())?;
    Ok(format!("wl_{}", URL_SAFE_NO_PAD.encode(bytes)))
}

/// The lowercase hex SHA-256 of `token`, as `grants.link_hash` keeps it.
#[must_use]
pub fn link_hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_random_and_hash_to_64_lowercase_hex() {
        let a = new_link_token().unwrap();
        let b = new_link_token().unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with("wl_"));
        let hash = link_hash(&a);
        assert_eq!(hash.len(), 64);
        assert!(
            hash.bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        );
        assert_eq!(hash, link_hash(&a));
        assert_ne!(hash, link_hash(&b));
    }
}
