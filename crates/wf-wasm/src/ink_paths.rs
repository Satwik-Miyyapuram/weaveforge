//! Ink note sidecar paths and chunk ids for JavaScript (wf-core `ink::ink_paths`). The JS names
//! match `packages/core/src/ink/parts-2.ts`.

use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::ink::ink_paths;

use super::to_js;

type JsResult<T> = Result<T, serde_wasm_bindgen::Error>;

/// [`is_ink_note_id`](ink_paths::is_ink_note_id).
#[wasm_bindgen(js_name = isInkNoteId)]
pub fn is_ink_note_id_js(id: &str) -> bool {
    ink_paths::is_ink_note_id(id)
}

/// [`ink_strokes_dir`](ink_paths::ink_strokes_dir): `x/foo.note.md` -> `x/foo.note.ink`,
/// legacy `x/foo.ink.md` -> `x/foo.ink`.
///
/// # Errors
///
/// Fails when `notePath` is not a safe markdown note path.
#[wasm_bindgen(js_name = inkStrokesDir)]
pub fn ink_strokes_dir_js(note_path: &str) -> JsResult<String> {
    ink_paths::ink_strokes_dir(note_path).map_err(serde_wasm_bindgen::Error::new)
}

/// [`ink_strokes_dir_sharer`](ink_paths::ink_strokes_dir_sharer): the other note with the
/// same strokes folder (`x/foo.md` <-> `x/foo.ink.md`), or `undefined`.
///
/// # Errors
///
/// Fails when `notePath` is not a safe markdown note path.
#[wasm_bindgen(js_name = inkStrokesDirSharer)]
pub fn ink_strokes_dir_sharer_js(note_path: &str) -> JsResult<Option<String>> {
    ink_paths::ink_strokes_dir_sharer(note_path).map_err(serde_wasm_bindgen::Error::new)
}

/// [`legacy_ink_dir`](ink_paths::legacy_ink_dir): `.ink/<id>`, read by the migration only.
///
/// # Errors
///
/// Fails when `noteId` is not a safe id.
#[wasm_bindgen(js_name = legacyInkDir)]
pub fn legacy_ink_dir_js(note_id: &str) -> JsResult<String> {
    ink_paths::legacy_ink_dir(note_id).map_err(serde_wasm_bindgen::Error::new)
}

/// [`ink_chunk_path`](ink_paths::ink_chunk_path).
///
/// # Errors
///
/// Fails when `chunkId` or `notePath` is unusable.
#[wasm_bindgen(js_name = inkChunkPath)]
pub fn ink_chunk_path_js(note_path: &str, chunk_id: &str) -> JsResult<String> {
    ink_paths::ink_chunk_path(note_path, chunk_id).map_err(serde_wasm_bindgen::Error::new)
}

/// [`parse_ink_chunk_path`](ink_paths::parse_ink_chunk_path): `{ notePath, chunkId }`, or `null`.
#[wasm_bindgen(
    js_name = parseInkChunkPath,
    unchecked_return_type = "{ notePath: string; chunkId: string } | null"
)]
pub fn parse_ink_chunk_path_js(path: &str) -> JsResult<JsValue> {
    match ink_paths::parse_ink_chunk_path(path) {
        Some(found) => to_js(&found),
        None => Ok(JsValue::NULL),
    }
}

/// [`next_ink_chunk_id`](ink_paths::next_ink_chunk_id): `page-<n>`, one past the highest page
/// number among `existing`.
///
/// # Errors
///
/// Fails when `existing` is not an array of strings.
#[wasm_bindgen(js_name = nextInkChunkId)]
pub fn next_ink_chunk_id_js(
    #[wasm_bindgen(unchecked_param_type = "readonly string[]")] existing: JsValue,
) -> JsResult<String> {
    let existing: Vec<String> = serde_wasm_bindgen::from_value(existing)?;
    Ok(ink_paths::next_ink_chunk_id(&existing))
}

/// [`chunk_id_of_file_name`](ink_paths::chunk_id_of_file_name): the chunk id a filename
/// names, or `null` when it is not `<chunk id>.inkb`.
#[must_use]
#[wasm_bindgen(js_name = inkChunkIdOfFileName, unchecked_return_type = "string | null")]
pub fn ink_chunk_id_of_file_name_js(name: &str) -> JsValue {
    let value = ink_paths::chunk_id_of_file_name(name).map(str::to_owned);
    value.map_or(JsValue::NULL, JsValue::from)
}

/// [`ink_chunk_blob_key`](ink_paths::ink_chunk_blob_key): where a chunk sits in the blob bucket.
///
/// # Errors
///
/// Fails when `noteId` or `chunkId` is unusable.
#[wasm_bindgen(js_name = inkChunkBlobKey)]
pub fn ink_chunk_blob_key_js(user_id: &str, note_id: &str, chunk_id: &str) -> JsResult<String> {
    ink_paths::ink_chunk_blob_key(user_id, note_id, chunk_id)
        .map_err(serde_wasm_bindgen::Error::new)
}

/// [`ink_chunk_blob_spec`](ink_paths::ink_chunk_blob_spec): `{ bucket, contentType }`.
#[wasm_bindgen(
    js_name = inkChunkBlobSpec,
    unchecked_return_type = "{ bucket: string; contentType: string }"
)]
pub fn ink_chunk_blob_spec_js() -> JsResult<JsValue> {
    to_js(&ink_paths::ink_chunk_blob_spec())
}

/// [`ink_chunk_ids_in_listing`](ink_paths::ink_chunk_ids_in_listing): the sorted chunk ids among
/// the `paths` of a folder listing.
///
/// # Errors
///
/// Fails when `paths` is not an array of strings.
#[wasm_bindgen(js_name = inkChunkIdsInListing, unchecked_return_type = "string[]")]
pub fn ink_chunk_ids_in_listing_js(
    #[wasm_bindgen(unchecked_param_type = "string[]")] paths: JsValue,
) -> JsResult<JsValue> {
    let paths: Vec<String> = serde_wasm_bindgen::from_value(paths)?;
    to_js(&ink_paths::ink_chunk_ids_in_listing(&paths))
}
