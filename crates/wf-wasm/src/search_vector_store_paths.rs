//! Vector-store cache paths (wf-core `search::vector_store_paths`).

use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::search::vector_store_paths as paths;

/// [`folder_cache_dir`](paths::folder_cache_dir): the workspace folder's vector cache directory.
#[wasm_bindgen(js_name = vectorFolderCacheDir)]
#[must_use]
pub fn vector_folder_cache_dir_js() -> String {
    paths::folder_cache_dir()
}

/// [`folder_path`](paths::folder_path): the workspace-folder file holding one corpus's vectors.
#[wasm_bindgen(js_name = vectorFolderPath)]
#[must_use]
pub fn vector_folder_path_js(project_id: Option<String>) -> String {
    paths::folder_path(project_id.as_deref())
}

/// [`is_vector_cache_file`](paths::is_vector_cache_file): whether a folder-cache entry is a vector file.
#[wasm_bindgen(js_name = isVectorCacheFile)]
#[must_use]
pub fn is_vector_cache_file_js(path: &str) -> bool {
    paths::is_vector_cache_file(path)
}
