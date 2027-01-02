//! `VectorIndex` for JavaScript (wf-core `search::vector_index`). The JS names match
//! `packages/wf-wasm/src/vector-index.ts`, which adds the typed wrappers.

#![allow(
    clippy::needless_pass_by_value,
    reason = "wasm-bindgen takes arguments by value"
)]

use js_sys::{Float32Array, Uint8Array};
use serde::Serialize;
use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::{JsCast, JsValue};
use wf_core::search::semantic_hits;
use wf_core::search::vector_index::{VectorError, VectorIndex as Core};

/// Chunk size for streaming float bytes across the JS/WASM boundary (256 KiB = 65,536 `f32`s).
const STREAM_CHUNK_FLOATS: usize = 65_536;
const STREAM_CHUNK_BYTES: usize = STREAM_CHUNK_FLOATS * 4;

/// Errors cross the boundary as their message; the TS wrapper rethrows them.
fn js_error(error: &VectorError) -> JsValue {
    JsValue::from_str(&error.to_string())
}

fn encode<T: Serialize>(value: &T) -> Result<JsValue, JsValue> {
    super::to_js(value).map_err(|error| JsValue::from_str(&error.to_string()))
}

fn ids_from(raw: JsValue) -> Result<Vec<String>, JsValue> {
    serde_wasm_bindgen::from_value(raw).map_err(|error| JsValue::from_str(&error.to_string()))
}

fn width_from(dimensions: u32) -> usize {
    usize::try_from(dimensions).unwrap_or(usize::MAX)
}

/// Brute-force cosine index over normalized vectors.
#[wasm_bindgen]
pub struct VectorIndex {
    inner: Core,
}

#[wasm_bindgen]
impl VectorIndex {
    /// The width every vector must have.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn dimensions(&self) -> u32 {
        u32::try_from(self.inner.dimensions()).unwrap_or(u32::MAX)
    }

    /// How many vectors are held.
    #[wasm_bindgen(getter)]
    #[must_use]
    pub fn size(&self) -> u32 {
        u32::try_from(self.inner.size()).unwrap_or(u32::MAX)
    }

    /// Every id held, in slot order.
    #[wasm_bindgen(js_name = allIds, unchecked_return_type = "string[]")]
    pub fn all_ids(&self) -> Result<JsValue, JsValue> {
        encode(&self.inner.all_ids())
    }

    /// Insert or replace; `values` is `ids.length * dimensions` long and is all-or-nothing.
    ///
    /// When `values` is a `Float32Array`, streams vectors across the JS/WASM boundary in
    /// 64 KiB chunks after pre-reserving capacity, avoiding a full duplicate float buffer
    /// in WASM linear memory.
    ///
    /// # Errors
    ///
    /// Fails when `ids` is not a string array or `values` has the wrong length.
    pub fn add(
        &mut self,
        #[wasm_bindgen(unchecked_param_type = "string[]")] ids: JsValue,
        #[wasm_bindgen(unchecked_param_type = "Float32Array | number[]")] values: JsValue,
    ) -> Result<(), JsValue> {
        let ids = ids_from(ids)?;
        let dims = self.inner.dimensions();
        match values.dyn_into::<Float32Array>() {
            Ok(array) => {
                let val_len = usize::try_from(array.length())
                    .map_err(|_| JsValue::from_str("vector values length overflow"))?;
                if Some(val_len) != ids.len().checked_mul(dims) {
                    return Err(js_error(&VectorError::Length {
                        ids: ids.len(),
                        dimensions: dims,
                        values: val_len,
                    }));
                }
                if ids.is_empty() {
                    return Ok(());
                }
                self.inner.reserve_for_ids(&ids);
                let vecs_per_chunk = (STREAM_CHUNK_FLOATS / dims).max(1);
                let mut buf = vec![0.0_f32; vecs_per_chunk * dims];
                let mut idx = 0_usize;
                while idx < ids.len() {
                    let n_vecs = (ids.len() - idx).min(vecs_per_chunk);
                    let n_floats = n_vecs * dims;
                    let start_u32 = u32::try_from(idx * dims)
                        .map_err(|_| JsValue::from_str("vector values offset overflow"))?;
                    let end_u32 = u32::try_from((idx + n_vecs) * dims)
                        .map_err(|_| JsValue::from_str("vector values offset overflow"))?;
                    array
                        .subarray(start_u32, end_u32)
                        .copy_to(&mut buf[..n_floats]);
                    self.inner
                        .add(&ids[idx..idx + n_vecs], &buf[..n_floats])
                        .map_err(|error| js_error(&error))?;
                    idx += n_vecs;
                }
                Ok(())
            }
            Err(raw) => {
                let values: Vec<f32> = serde_wasm_bindgen::from_value(raw)
                    .map_err(|error| JsValue::from_str(&error.to_string()))?;
                self.inner
                    .add(&ids, &values)
                    .map_err(|error| js_error(&error))
            }
        }
    }

    /// Remove by id; unknown ids are ignored.
    ///
    /// # Errors
    ///
    /// Fails when `ids` is not a string array.
    pub fn remove(
        &mut self,
        #[wasm_bindgen(unchecked_param_type = "string[]")] ids: JsValue,
    ) -> Result<(), JsValue> {
        let ids = ids_from(ids)?;
        self.inner.remove(&ids);
        Ok(())
    }

    /// The documents the held passages belong to, each once, in slot order.
    #[wasm_bindgen(js_name = documentIds, unchecked_return_type = "string[]")]
    pub fn document_ids(&self) -> Result<JsValue, JsValue> {
        encode(&self.inner.document_ids())
    }

    /// Remove every passage of the given documents; unknown ones are ignored.
    ///
    /// # Errors
    ///
    /// Fails when `docs` is not a string array.
    #[wasm_bindgen(js_name = removeDocuments)]
    pub fn remove_documents(
        &mut self,
        #[wasm_bindgen(unchecked_param_type = "string[]")] docs: JsValue,
    ) -> Result<(), JsValue> {
        let docs = ids_from(docs)?;
        self.inner.remove_documents(&docs);
        Ok(())
    }

    /// The packed bytes; read back with `vectorIndexFromBytes`.
    ///
    /// Streams float payloads in 64 KiB chunks directly into a JS `Uint8Array`,
    /// avoiding a full duplicate byte buffer in WASM linear memory.
    ///
    /// # Errors
    ///
    /// Fails if the serialized index exceeds the `Uint8Array` length limit.
    #[wasm_bindgen(js_name = toBytes)]
    pub fn to_bytes(&self) -> Result<Uint8Array, JsValue> {
        let header = self.inner.header_bytes();
        let data = self.inner.raw_data();
        let data_bytes = data
            .len()
            .checked_mul(4)
            .ok_or_else(|| JsValue::from_str("vector index byte length overflow"))?;
        let total_len = header
            .len()
            .checked_add(data_bytes)
            .ok_or_else(|| JsValue::from_str("vector index byte length overflow"))?;
        let total_len_u32 = u32::try_from(total_len)
            .map_err(|_| JsValue::from_str("vector index exceeds Uint8Array limit"))?;
        let header_len_u32 = u32::try_from(header.len())
            .map_err(|_| JsValue::from_str("vector index header exceeds Uint8Array limit"))?;

        let out = Uint8Array::new_with_length(total_len_u32);
        out.subarray(0, header_len_u32).copy_from(&header);

        let mut buf = vec![0_u8; STREAM_CHUNK_BYTES];
        let mut offset = header_len_u32;
        for chunk in data.chunks(STREAM_CHUNK_FLOATS) {
            let byte_len = chunk.len() * 4;
            for (dst, &value) in buf[..byte_len].as_chunks_mut::<4>().0.iter_mut().zip(chunk) {
                *dst = value.to_le_bytes();
            }
            let byte_len_u32 = u32::try_from(byte_len)
                .map_err(|_| JsValue::from_str("vector chunk exceeds u32 limit"))?;
            let end = offset
                .checked_add(byte_len_u32)
                .ok_or_else(|| JsValue::from_str("vector index offset overflow"))?;
            out.subarray(offset, end).copy_from(&buf[..byte_len]);
            offset = end;
        }
        Ok(out)
    }

    /// Nearest documents to `query`, one hit per document (wf-core `semantic_hits::search_docs`).
    ///
    /// # Errors
    ///
    /// Fails when `query` is not the index width.
    #[wasm_bindgen(js_name = searchDocs, unchecked_return_type = "{ id: string; score: number }[]")]
    pub fn search_docs(&self, query: Vec<f32>, limit: u32) -> Result<JsValue, JsValue> {
        let hits = semantic_hits::search_docs(&self.inner, &query, width_from(limit))
            .map_err(|error| js_error(&error))?;
        encode(&hits)
    }

    /// Documents nearest to one already indexed, from its own passages (wf-core `semantic_hits::nearest_docs`).
    ///
    /// # Errors
    ///
    /// Fails when a stored passage is not the index width.
    #[wasm_bindgen(js_name = nearestDocs, unchecked_return_type = "{ id: string; score: number }[]")]
    pub fn nearest_docs(&self, doc_id: &str, limit: u32) -> Result<JsValue, JsValue> {
        let hits = semantic_hits::nearest_docs(&self.inner, doc_id, width_from(limit))
            .map_err(|error| js_error(&error))?;
        encode(&hits)
    }
}

/// An empty index `dimensions` wide.
///
/// # Errors
///
/// Fails when `dimensions` is zero.
#[wasm_bindgen(js_name = createVectorIndex)]
pub fn create_vector_index(dimensions: u32) -> Result<VectorIndex, JsValue> {
    Core::new(width_from(dimensions))
        .map(|inner| VectorIndex { inner })
        .map_err(|error| js_error(&error))
}

/// Reads the header prefix from a JS `Uint8Array` by doubling the read window
/// until `Core::parse_header` succeeds, avoiding copying the float payload.
fn read_header(
    bytes: &Uint8Array,
    total_len: usize,
) -> Result<(usize, usize, Vec<String>, usize), JsValue> {
    let mut prefix_len = total_len.min(STREAM_CHUNK_BYTES);
    let mut header_buf = vec![0_u8; prefix_len];
    let mut copied = 0_usize;
    loop {
        if prefix_len > copied {
            let start_u32 = u32::try_from(copied)
                .map_err(|_| JsValue::from_str("vector header offset overflow"))?;
            let end_u32 = u32::try_from(prefix_len)
                .map_err(|_| JsValue::from_str("vector header length overflow"))?;
            bytes
                .subarray(start_u32, end_u32)
                .copy_to(&mut header_buf[copied..prefix_len]);
            copied = prefix_len;
        }
        match Core::parse_header(&header_buf) {
            Ok(parsed) => return Ok(parsed),
            Err(VectorError::Malformed(msg))
                if msg.contains("truncated") && prefix_len < total_len =>
            {
                prefix_len = prefix_len.saturating_mul(2).min(total_len);
                header_buf.resize(prefix_len, 0);
            }
            Err(error) => return Err(js_error(&error)),
        }
    }
}

/// Rebuild an index from `VectorIndex.toBytes()` output.
///
/// Streams float payloads in 64 KiB chunks from the JS `Uint8Array`,
/// avoiding a full duplicate byte buffer in WASM linear memory.
///
/// # Errors
///
/// Fails when the bytes are truncated, have trailing data, or repeat an id.
#[wasm_bindgen(js_name = vectorIndexFromBytes)]
pub fn vector_index_from_bytes(bytes: Uint8Array) -> Result<VectorIndex, JsValue> {
    let total_len = usize::try_from(bytes.length())
        .map_err(|_| JsValue::from_str("vector index length overflow"))?;
    let (dimensions, count, ids, header_len) = read_header(&bytes, total_len)?;

    let expected_floats = count
        .checked_mul(dimensions)
        .ok_or_else(|| js_error(&VectorError::Malformed("size overflow")))?;
    let expected_data_bytes = expected_floats
        .checked_mul(4)
        .ok_or_else(|| js_error(&VectorError::Malformed("size overflow")))?;
    let expected_total = header_len
        .checked_add(expected_data_bytes)
        .ok_or_else(|| js_error(&VectorError::Malformed("size overflow")))?;

    if total_len < expected_total {
        return Err(js_error(&VectorError::Malformed("truncated vector data")));
    }
    if total_len > expected_total {
        return Err(js_error(&VectorError::Malformed("trailing bytes")));
    }

    let mut data = Vec::with_capacity(expected_floats);
    let mut buf = vec![0_u8; STREAM_CHUNK_BYTES];
    let mut offset = header_len;
    while offset < expected_total {
        let chunk_bytes = (expected_total - offset).min(STREAM_CHUNK_BYTES);
        let start_u32 =
            u32::try_from(offset).map_err(|_| JsValue::from_str("vector data offset overflow"))?;
        let end_u32 = u32::try_from(offset + chunk_bytes)
            .map_err(|_| JsValue::from_str("vector data offset overflow"))?;
        bytes
            .subarray(start_u32, end_u32)
            .copy_to(&mut buf[..chunk_bytes]);
        for &raw in buf[..chunk_bytes].as_chunks::<4>().0 {
            data.push(f32::from_le_bytes(raw));
        }
        offset += chunk_bytes;
    }

    Core::from_parts(dimensions, ids, data)
        .map(|inner| VectorIndex { inner })
        .map_err(|error| js_error(&error))
}
