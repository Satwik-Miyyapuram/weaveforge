//! Overleaf Workshop checks for JavaScript (wf-core `overleaf_workshop`): the session-id shape and
//! the project list the projects route returns. Sorting the list by name stays in TypeScript.

use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::wasm_bindgen;

use super::to_js;

type JsResult<T> = Result<T, JsValue>;

/// True when `id` is an Overleaf session id: a stored-row UUID or a sealed `wst1.<iv>.<ciphertext>`
/// token. The caller checks it is a string first.
#[wasm_bindgen(js_name = isWorkshopSessionId)]
pub fn is_workshop_session_id(id: &str) -> bool {
    wf_core::overleaf_workshop::is_session_id(id)
}

/// The `{id, name}` projects in a projects-route body, in the route's order. `null` when
/// `projects` is not an array.
#[wasm_bindgen(
    js_name = workshopProjectList,
    unchecked_return_type = "{ id: string; name: string }[] | null"
)]
pub fn workshop_project_list_js(
    #[wasm_bindgen(unchecked_param_type = "unknown")] body: JsValue,
) -> JsResult<JsValue> {
    let body: serde_json::Value = serde_wasm_bindgen::from_value(body)?;
    let projects = wf_core::overleaf_workshop::workshop_projects(&body);
    to_js(&projects).map_err(JsValue::from)
}
