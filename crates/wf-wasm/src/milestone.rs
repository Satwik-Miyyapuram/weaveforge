//! Milestone domain rules for JavaScript (wf-core `plan::milestone`). The JS names match
//! `packages/core/src/features/plan/domain/parts.ts`.

use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::plan::milestone::{self};

/// [`is_iso_day`](milestone::is_iso_day).
#[wasm_bindgen(js_name = isIsoDay)]
#[allow(
    clippy::needless_pass_by_value,
    reason = "wasm_bindgen takes strings by value"
)]
pub fn is_iso_day_js(value: String) -> bool {
    milestone::is_iso_day(&value)
}
