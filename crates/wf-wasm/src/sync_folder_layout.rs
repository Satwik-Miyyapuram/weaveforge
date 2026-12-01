//! Folder layout and mirror helpers for JavaScript (wf-core `sync::folder_layout`,
//! `sync::folder_mirror::unstamp_for_compare`).

use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::sync::folder_layout;
use wf_core::sync::folder_mirror;

/// [`folder_title_from_path`](folder_layout::folder_title_from_path).
#[wasm_bindgen(js_name = folderTitleFromPath)]
#[must_use]
pub fn folder_title_from_path_js(path: &str) -> String {
    folder_layout::folder_title_from_path(path)
}

/// [`holds_project_layout`](folder_layout::holds_project_layout).
#[wasm_bindgen(js_name = holdsProjectLayout)]
#[allow(clippy::needless_pass_by_value)] // wasm-bindgen needs owned Vec<String> arguments.
#[must_use]
pub fn holds_project_layout_js(
    #[wasm_bindgen(unchecked_param_type = "readonly string[]")] children: Vec<String>,
) -> bool {
    folder_layout::holds_project_layout(&children)
}

/// [`unstamp_for_compare`](folder_mirror::unstamp_for_compare): `text` with a README or manifest's
/// export time blanked, for comparing two copies of a mirrored file.
#[wasm_bindgen(js_name = unstampForCompare)]
#[must_use]
pub fn unstamp_for_compare_js(path: &str, text: &str) -> String {
    folder_mirror::unstamp_for_compare(path, text)
}
