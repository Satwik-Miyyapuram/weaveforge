//! The stored vector file's framing (wf-core `search::vector_codec`), used by the
//! workspace-folder and local vector caches.

use js_sys::{Object, Reflect, Uint8Array};
use wasm_bindgen::JsValue;
use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::search::vector_codec::VectorFileHead;

use super::to_js;
use super::vector_index::VectorIndex;

/// Bytes of the little-endian head-length prefix (matches `wf_core::search::vector_codec`).
const LENGTH_BYTES: u32 = 4;

/// [`VectorIndex::to_bytes`] with its model, dimensions and content hashes, as the semantic
/// index's `serialize()` stores it: `{ model, dimensions, bytes, hashes }`. `hashes` is the
/// `Map` of embedded text hashes, copied to a plain object.
///
/// # Errors
///
/// Fails if `embedded` is not an iterable of `[string, string]` pairs.
#[wasm_bindgen(
    js_name = packVectorIndex,
    unchecked_return_type = "{ readonly model: string; readonly dimensions: number; readonly bytes: Uint8Array; readonly hashes: Readonly<Record<string, string>> }"
)]
pub fn pack_vector_index_js(
    model: &str,
    index: &VectorIndex,
    #[wasm_bindgen(unchecked_param_type = "Iterable<readonly [string, string]>")] embedded: JsValue,
) -> Result<JsValue, JsValue> {
    let hashes = Object::from_entries(&embedded)?;
    let out = Object::new();
    let _ = Reflect::set(&out, &"model".into(), &JsValue::from_str(model))?;
    let _ = Reflect::set(
        &out,
        &"dimensions".into(),
        &JsValue::from_f64(f64::from(index.dimensions())),
    )?;
    let _ = Reflect::set(&out, &"bytes".into(), &index.to_bytes()?.into())?;
    let _ = Reflect::set(&out, &"hashes".into(), &hashes)?;
    Ok(out.into())
}

/// Frames `head` and `bytes` using the `wf_core::search::vector_codec` binary layout directly
/// in JS memory so large vector blobs never enter or grow WASM linear memory.
///
/// # Errors
///
/// Fails if `head` is not a valid `VectorFileHead` or the framed payload exceeds `u32::MAX`.
#[wasm_bindgen(js_name = packVectors)]
#[allow(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen exports take owned values"
)]
pub fn pack_vectors_js(
    #[wasm_bindgen(unchecked_param_type = "B.VectorFileHead")] head: JsValue,
    bytes: Uint8Array,
) -> Result<Uint8Array, JsValue> {
    let head: VectorFileHead = serde_wasm_bindgen::from_value(head)?;
    let json = serde_json::to_vec(&head).map_err(|error| JsValue::from_str(&error.to_string()))?;
    let json_len = u32::try_from(json.len())
        .map_err(|_| JsValue::from_str("vector file head exceeds u32 length"))?;
    let prefix_len = LENGTH_BYTES
        .checked_add(json_len)
        .ok_or_else(|| JsValue::from_str("vector file head length overflow"))?;
    let total_len = prefix_len
        .checked_add(bytes.length())
        .ok_or_else(|| JsValue::from_str("vector file exceeds Uint8Array limit"))?;

    let mut prefix = Vec::with_capacity(4 + json.len());
    prefix.extend_from_slice(&json_len.to_le_bytes());
    prefix.extend_from_slice(&json);

    let out = Uint8Array::new_with_length(total_len);
    out.subarray(0, prefix_len).copy_from(&prefix);
    out.set(&bytes, prefix_len);
    Ok(out)
}

/// Unpacks a stored vector file by reading only its length-prefixed JSON head into WASM and
/// slicing the raw blob directly in JS memory (`null` if torn or invalid).
///
/// # Errors
///
/// Fails only if the head cannot be serialised back to JS.
#[wasm_bindgen(
    js_name = unpackVectors,
    unchecked_return_type = "(B.VectorFileHead & { bytes: Uint8Array }) | null"
)]
#[allow(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen exports take owned values"
)]
pub fn unpack_vectors_js(file: Uint8Array) -> Result<JsValue, JsValue> {
    let total_len = file.length();
    if total_len < LENGTH_BYTES {
        return Ok(JsValue::NULL);
    }
    let mut len_buf = [0_u8; 4];
    file.subarray(0, LENGTH_BYTES).copy_to(&mut len_buf);
    let head_len = u32::from_le_bytes(len_buf);
    let Some(head_end) = LENGTH_BYTES.checked_add(head_len) else {
        return Ok(JsValue::NULL);
    };
    if head_end > total_len {
        return Ok(JsValue::NULL);
    }
    let Ok(head_len_usize) = usize::try_from(head_len) else {
        return Ok(JsValue::NULL);
    };
    let mut head_bytes = vec![0_u8; head_len_usize];
    file.subarray(LENGTH_BYTES, head_end)
        .copy_to(&mut head_bytes);
    let Ok(head) = serde_json::from_slice::<VectorFileHead>(&head_bytes) else {
        return Ok(JsValue::NULL);
    };
    let out = to_js(&head)?;
    let _ = Reflect::set(
        &out,
        &JsValue::from_str("bytes"),
        &file.slice(head_end, total_len).into(),
    )?;
    Ok(out)
}
