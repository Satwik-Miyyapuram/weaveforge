//! Blob storage settings read from the environment: the hot (R2) and cold tiers.
//! Ported from apps/web/src/storage/config.ts and providers/s3/s3-blob-store.ts.

use crate::s3::S3Target;

/// Blob storage settings, read once at startup.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageConfig {
    /// True when the blob provider is "tiered".
    pub tiered: bool,
    /// Hot (R2) target, or the error naming the missing settings.
    pub hot: Result<S3Target, String>,
    /// Cold target; None means cold reads and writes go to hot.
    pub cold: Option<S3Target>,
    /// Secret for signing blob view tokens (BLOB_VIEW_SECRET).
    pub view_secret: Option<String>,
    /// Fixed base URL for signed blob views (BLOB_VIEW_ORIGIN); None derives
    /// it from the request headers only when the host is explicitly allowed.
    pub view_origin: Option<String>,
    /// Allowed `host[:port]` values when deriving signed blob view origins from
    /// request headers (BLOB_VIEW_ALLOWED_HOSTS), in addition to `allowed_origins`.
    pub view_allowed_hosts: Vec<String>,
}

/// Reads a variable, trimmed; None when unset or blank.
fn value(get: &impl Fn(&str) -> Option<String>, name: &str) -> Option<String> {
    get(name)
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Shortest `BLOB_VIEW_SECRET` accepted: 32 bytes, as an HMAC key should be.
/// `openssl rand -base64 48` gives 64 characters.
pub const MIN_VIEW_SECRET_LEN: usize = 32;

/// `BLOB_VIEW_SECRET`, trimmed; None when unset, blank or shorter than
/// `MIN_VIEW_SECRET_LEN`, so a weak key reads as "not configured".
fn view_secret(get: &impl Fn(&str) -> Option<String>) -> Option<String> {
    let secret = value(get, "BLOB_VIEW_SECRET")?;
    if secret.len() < MIN_VIEW_SECRET_LEN {
        eprintln!(
            "[storage] BLOB_VIEW_SECRET is shorter than {MIN_VIEW_SECRET_LEN} bytes; blob viewing stays off."
        );
        return None;
    }
    Some(secret)
}

impl StorageConfig {
    /// Reads the storage settings through `get`, an environment lookup.
    #[must_use]
    pub fn from_env(get: impl Fn(&str) -> Option<String>) -> StorageConfig {
        let provider =
            value(&get, "NEXT_PUBLIC_BLOB_PROVIDER").or_else(|| value(&get, "BLOB_PROVIDER"));
        let tiered = provider.as_deref() == Some("tiered");

        let hot = match (
            value(&get, "R2_ACCOUNT_ID"),
            value(&get, "R2_ACCESS_KEY_ID"),
            value(&get, "R2_SECRET_ACCESS_KEY"),
            value(&get, "R2_BUCKET"),
        ) {
            (Some(account), Some(access_key_id), Some(secret_access_key), Some(bucket)) => {
                Ok(S3Target {
                    endpoint: format!("https://{account}.r2.cloudflarestorage.com"),
                    region: "auto".into(),
                    bucket,
                    access_key_id,
                    secret_access_key,
                })
            }
            (account, access_key, secret_key, bucket) => {
                let unset = [
                    ("R2_ACCOUNT_ID", account.is_none()),
                    ("R2_ACCESS_KEY_ID", access_key.is_none()),
                    ("R2_SECRET_ACCESS_KEY", secret_key.is_none()),
                    ("R2_BUCKET", bucket.is_none()),
                ];
                let missing: Vec<&str> = unset
                    .iter()
                    .filter_map(|(name, is_unset)| is_unset.then_some(*name))
                    .collect();
                Err(format!(
                    "Tiered storage is not configured: missing {}.",
                    missing.join(", ")
                ))
            }
        };

        let cold = match (
            value(&get, "BLOB_COLD_ENDPOINT"),
            value(&get, "BLOB_COLD_ACCESS_KEY_ID"),
            value(&get, "BLOB_COLD_SECRET_ACCESS_KEY"),
            value(&get, "BLOB_COLD_BUCKET"),
        ) {
            (Some(endpoint), Some(access_key_id), Some(secret_access_key), Some(bucket)) => {
                Some(S3Target {
                    endpoint: endpoint.trim_end_matches('/').to_string(),
                    region: "auto".into(),
                    bucket,
                    access_key_id,
                    secret_access_key,
                })
            }
            _ => None,
        };

        let view_allowed_hosts = value(&get, "BLOB_VIEW_ALLOWED_HOSTS")
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .filter(|host| !host.is_empty())
            .map(str::to_ascii_lowercase)
            .collect();

        StorageConfig {
            tiered,
            hot,
            cold,
            view_secret: view_secret(&get),
            view_origin: value(&get, "BLOB_VIEW_ORIGIN")
                .map(|v| v.trim_end_matches('/').to_string()),
            view_allowed_hosts,
        }
    }

    /// The target for a tier: cold when configured, otherwise hot.
    pub fn target_for(&self, tier: &str) -> Result<&S3Target, String> {
        match (tier, &self.cold) {
            ("cold", Some(cold)) => Ok(cold),
            _ => self.hot.as_ref().map_err(String::clone),
        }
    }
}

impl Default for StorageConfig {
    fn default() -> Self {
        Self::from_env(|_| None)
    }
}
