//! Explorer create, rename and move rules (wf-core `editor_workspace::explorer_edit`).

use std::collections::HashSet;

use js_sys::{Array, Reflect};
use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::editor_workspace::explorer_edit as edit;
use wf_core::editor_workspace::workspace_tree::WorkspaceTreeNode;

use super::{from_js_json_only, to_js_json};

/// [`root_key`](edit::root_key).
///
/// # Errors
///
/// Fails if the argument is not an editable root, or the result cannot be serialised.
#[wasm_bindgen(js_name = rootKey, unchecked_return_type = "string")]
pub fn root_key_js(
    #[wasm_bindgen(unchecked_param_type = "B.EditableRoot")] root: JsValue,
) -> Result<JsValue, JsValue> {
    let root: edit::EditableRoot = from_js_json_only(root)?;
    to_js_json(&edit::root_key(root))
}

/// [`root_of`](edit::root_of).
///
/// # Errors
///
/// Fails if the node does not have the expected shape, or the result cannot be serialised.
#[wasm_bindgen(js_name = rootOf, unchecked_return_type = "B.EditableRoot | null")]
pub fn root_of_js(
    #[wasm_bindgen(unchecked_param_type = "B.WorkspaceTreeNode")] node: JsValue,
) -> Result<JsValue, JsValue> {
    let node: WorkspaceTreeNode = from_js_json_only(node)?;
    edit::root_of(&node).map_or(Ok(JsValue::NULL), |v| to_js_json(&v))
}

/// [`creatable_under`](edit::creatable_under).
///
/// # Errors
///
/// Fails if the node does not have the expected shape, or the result cannot be serialised.
#[wasm_bindgen(js_name = creatableUnder, unchecked_return_type = "readonly B.CreateKind[]")]
pub fn creatable_under_js(
    #[wasm_bindgen(unchecked_param_type = "B.WorkspaceTreeNode")] node: JsValue,
) -> Result<JsValue, JsValue> {
    let node: WorkspaceTreeNode = from_js_json_only(node)?;
    to_js_json(&edit::creatable_under(&node))
}

/// [`creation_kind_for`](edit::creation_kind_for): the kind the "new file" gestures make for the
/// document on screen. `active` is `undefined` when no document is open.
///
/// # Errors
///
/// Fails if the result cannot be serialised.
#[wasm_bindgen(js_name = creationKindFor, unchecked_return_type = "B.CreateKind")]
#[allow(clippy::needless_pass_by_value)] // wasm-bindgen needs owned arguments.
pub fn creation_kind_for_js(
    #[wasm_bindgen(unchecked_param_type = "{ kind: string } | undefined")] active: JsValue,
) -> Result<JsValue, JsValue> {
    let active_kind = if active.is_undefined() || active.is_null() {
        None
    } else {
        Reflect::get(&active, &JsValue::from_str("kind"))
            .ok()
            .and_then(|kind| kind.as_string())
    };
    to_js_json(&edit::creation_kind_for(active_kind.as_deref()))
}

/// [`can_rename`](edit::can_rename).
///
/// # Errors
///
/// Fails if the node does not have the expected shape, or the result cannot be serialised.
#[wasm_bindgen(js_name = canRename, unchecked_return_type = "boolean")]
pub fn can_rename_js(
    #[wasm_bindgen(unchecked_param_type = "B.WorkspaceTreeNode")] node: JsValue,
) -> Result<JsValue, JsValue> {
    let node: WorkspaceTreeNode = from_js_json_only(node)?;
    to_js_json(&edit::can_rename(&node))
}

/// [`creation_target`](edit::creation_target): where a "new file" lands. `active` is `undefined`
/// when no document is open (a missing `parentId` means the root), `folders` the ids of the notes
/// made as folders.
///
/// # Errors
///
/// Fails if an argument does not have the expected shape, or the result cannot be serialised.
#[wasm_bindgen(js_name = creationTarget, unchecked_return_type = "B.CreationTarget")]
pub fn creation_target_js(
    #[wasm_bindgen(unchecked_param_type = "B.CreateKind")] kind: JsValue,
    #[wasm_bindgen(
        unchecked_param_type = "{ kind: string; id: string; parentId?: string } | undefined"
    )]
    active: JsValue,
    #[wasm_bindgen(unchecked_param_type = "ReadonlySet<string>")] folders: &JsValue,
) -> Result<JsValue, JsValue> {
    let kind: edit::CreateKind = from_js_json_only(kind)?;
    let active: Option<edit::ActiveDocument> = from_js_json_only(active)?;
    let folders: Vec<String> = from_js_json_only(Array::from(folders).into())?;
    let folders: HashSet<String> = folders.into_iter().collect();
    to_js_json(&edit::creation_target(kind, active.as_ref(), &folders))
}

/// [`can_drop`](edit::can_drop).
///
/// # Errors
///
/// Fails if an argument does not have the expected shape, or the result cannot be serialised.
#[wasm_bindgen(js_name = canDrop, unchecked_return_type = "boolean")]
pub fn can_drop_js(
    #[wasm_bindgen(unchecked_param_type = "B.WorkspaceTreeNode")] source: JsValue,
    #[wasm_bindgen(unchecked_param_type = "B.WorkspaceTreeNode")] target: JsValue,
) -> Result<JsValue, JsValue> {
    let source: WorkspaceTreeNode = from_js_json_only(source)?;
    let target: WorkspaceTreeNode = from_js_json_only(target)?;
    to_js_json(&edit::can_drop(&source, &target))
}

/// [`drop_parent_id`](edit::drop_parent_id).
///
/// # Errors
///
/// Fails if the node does not have the expected shape, or the result cannot be serialised.
#[wasm_bindgen(js_name = dropParentId, unchecked_return_type = "string | null")]
pub fn drop_parent_id_js(
    #[wasm_bindgen(unchecked_param_type = "B.WorkspaceTreeNode")] target: JsValue,
) -> Result<JsValue, JsValue> {
    let target: WorkspaceTreeNode = from_js_json_only(target)?;
    edit::drop_parent_id(&target).map_or(Ok(JsValue::NULL), |v| to_js_json(&v))
}

/// [`draft_placeholder`](edit::draft_placeholder).
///
/// # Errors
///
/// Fails if the argument is not a create kind, or the result cannot be serialised.
#[wasm_bindgen(js_name = draftPlaceholder, unchecked_return_type = "string")]
pub fn draft_placeholder_js(
    #[wasm_bindgen(unchecked_param_type = "B.CreateKind")] kind: JsValue,
) -> Result<JsValue, JsValue> {
    let kind: edit::CreateKind = from_js_json_only(kind)?;
    to_js_json(&edit::draft_placeholder(kind))
}

/// [`draft_icon`](edit::draft_icon).
///
/// # Errors
///
/// Fails if the argument is not a create kind, or the result cannot be serialised.
#[wasm_bindgen(js_name = draftIcon, unchecked_return_type = "string")]
pub fn draft_icon_js(
    #[wasm_bindgen(unchecked_param_type = "B.CreateKind")] kind: JsValue,
) -> Result<JsValue, JsValue> {
    let kind: edit::CreateKind = from_js_json_only(kind)?;
    to_js_json(&edit::draft_icon(kind))
}

/// [`draft_makes`](edit::draft_makes).
///
/// # Errors
///
/// Fails if the argument is not a create kind, or the result cannot be serialised.
#[wasm_bindgen(js_name = draftMakes, unchecked_return_type = "B.DraftMakes")]
pub fn draft_makes_js(
    #[wasm_bindgen(unchecked_param_type = "B.CreateKind")] kind: JsValue,
) -> Result<JsValue, JsValue> {
    let kind: edit::CreateKind = from_js_json_only(kind)?;
    to_js_json(&edit::draft_makes(kind))
}
