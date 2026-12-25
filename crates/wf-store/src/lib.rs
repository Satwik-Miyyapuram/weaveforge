//! WeaveForge native I/O: the workspace folder, blobs, git and models. Never built for WASM.
#![forbid(unsafe_code)]

pub mod bases;
pub mod checked_write;
/// Native sentence embeddings matching transformers.js q8 models.
#[cfg(feature = "embeddings")]
pub mod embed;
pub mod files;
pub mod git;
pub mod root;
pub mod vault;
pub mod workspace_fs;

use std::time::{SystemTime, UNIX_EPOCH};

/// Current time as milliseconds since the Unix epoch; 0 if the clock is before 1970.
pub(crate) fn now_ms() -> i64 {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis());
    i64::try_from(ms).unwrap_or(i64::MAX)
}

/// Converts a `SystemTime` to milliseconds since the Unix epoch; 0 if before 1970.
pub(crate) fn to_epoch_ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}
