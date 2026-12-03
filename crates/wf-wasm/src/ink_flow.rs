//! Flowing ink notes for JavaScript (wf-core `ink::flow`, `ink::chunk_flow`).
//! The JS names match `packages/core/src/ink/flow.ts`.

use serde::Serialize;
use wasm_bindgen::prelude::{JsError, JsValue, wasm_bindgen};
use wf_core::ink::chunk_flow::{self, FlowSection};
use wf_core::ink::flow::{self, Anchor, Block, PageBlock, PageBreak};
use wf_core::ink::flow_note::{self, StoredSheet};
use wf_core::ink::ink_page::InkPage;
use wf_core::ink::{flow_blocks, flow_layout, flow_page};

use super::to_js;

fn from<T: serde::de::DeserializeOwned>(value: JsValue) -> Result<T, JsError> {
    serde_wasm_bindgen::from_value(value).map_err(|error| JsError::new(&error.to_string()))
}

fn js(value: &impl Serialize) -> Result<JsValue, JsError> {
    to_js(value).map_err(|error| JsError::new(&error.to_string()))
}

/// [`anchor_at`](flow::anchor_at): the anchor of a stroke starting at `(x, y)`.
///
/// # Errors
///
/// Fails when `blocks` is not a list of blocks.
#[wasm_bindgen(js_name = inkAnchorAt, unchecked_return_type = "B.Anchor")]
pub fn ink_anchor_at_js(
    x: f64,
    y: f64,
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] blocks: JsValue,
) -> Result<JsValue, JsError> {
    js(&flow::anchor_at(x, y, &from::<Vec<Block>>(blocks)?))
}

/// [`place`](flow::place): the stroke origin an anchor places on the layout.
///
/// # Errors
///
/// Fails when the arguments are not an anchor and a list of blocks.
#[wasm_bindgen(js_name = inkPlaceAnchor)]
pub fn ink_place_anchor_js(
    #[wasm_bindgen(unchecked_param_type = "B.Anchor")] anchor: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] blocks: JsValue,
) -> Result<Vec<f64>, JsError> {
    let (x, y) = flow::place(from::<Anchor>(anchor)?, &from::<Vec<Block>>(blocks)?);
    Ok(vec![x, y])
}

/// [`fingerprint`](flow::fingerprint): a block's text hash, blind to whitespace.
#[must_use]
#[wasm_bindgen(js_name = inkBlockFingerprint)]
pub fn ink_block_fingerprint_js(text: &str) -> u32 {
    flow::fingerprint(text)
}

/// [`match_blocks`](flow::match_blocks): each old block's new index, or `null`.
///
/// # Errors
///
/// Fails only if the result cannot be converted.
#[wasm_bindgen(js_name = inkMatchBlocks, unchecked_return_type = "(number | null)[]")]
pub fn ink_match_blocks_js(old: &[u32], new: &[u32]) -> Result<JsValue, JsError> {
    js(&flow::match_blocks(old, new))
}

/// [`reanchor`](flow::reanchor): anchors moved onto the new blocks.
///
/// # Errors
///
/// Fails when the arguments are not anchors, matches and blocks.
#[wasm_bindgen(js_name = inkReanchor, unchecked_return_type = "B.Anchor[]")]
pub fn ink_reanchor_js(
    #[wasm_bindgen(unchecked_param_type = "readonly B.Anchor[]")] anchors: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly (number | null)[]")] matched: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] old_blocks: JsValue,
) -> Result<JsValue, JsError> {
    js(&flow::reanchor(
        &from::<Vec<Anchor>>(anchors)?,
        &from::<Vec<Option<usize>>>(matched)?,
        &from::<Vec<Block>>(old_blocks)?,
    ))
}

/// [`paginate`](flow::paginate): where each sheet starts.
///
/// # Errors
///
/// Fails when `blocks` is not a list of page blocks.
#[wasm_bindgen(js_name = inkPaginate, unchecked_return_type = "B.PageBreak[]")]
pub fn ink_paginate_js(
    #[wasm_bindgen(unchecked_param_type = "readonly B.PageBlock[]")] blocks: JsValue,
    page_height: f64,
) -> Result<JsValue, JsError> {
    js(&flow::paginate(
        &from::<Vec<PageBlock>>(blocks)?,
        page_height,
    ))
}

/// [`encode_ink_flow_chunk_body`](chunk_flow::encode_ink_flow_chunk_body): a page and its flow
/// section packed into an uncompressed version 2 body.
///
/// # Errors
///
/// Fails on a page or section the format cannot hold.
#[wasm_bindgen(js_name = encodeInkFlowChunkBody)]
pub fn encode_ink_flow_chunk_body_js(
    #[wasm_bindgen(unchecked_param_type = "object")] page: JsValue,
    #[wasm_bindgen(unchecked_param_type = "B.FlowSection")] section: JsValue,
) -> Result<Vec<u8>, JsError> {
    chunk_flow::encode_ink_flow_chunk_body(&from::<InkPage>(page)?, &from::<FlowSection>(section)?)
        .map_err(|error| JsError::new(&error))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FlowBody {
    base_length: usize,
    info: wf_core::ink::chunk::InkChunkBodyInfo,
    section: FlowSection,
}

/// [`check_ink_flow_chunk_body`](chunk_flow::check_ink_flow_chunk_body): the version 1 part's
/// length and info, and the flow section, of a body that passed every check.
///
/// # Errors
///
/// Fails on a body whose tables or section do not add up.
#[wasm_bindgen(
    js_name = checkInkFlowChunkBody,
    unchecked_return_type = "{ baseLength: number; info: B.InkChunkBodyInfo; section: B.FlowSection }"
)]
pub fn check_ink_flow_chunk_body_js(body: &[u8]) -> Result<JsValue, JsError> {
    let (base_length, info, section) =
        chunk_flow::check_ink_flow_chunk_body(body).map_err(|error| JsError::new(&error))?;
    js(&FlowBody {
        base_length,
        info,
        section,
    })
}

#[derive(Serialize)]
struct AnchoredPage {
    page: InkPage,
    section: FlowSection,
}

/// [`anchor_page`](flow_page::anchor_page): the page with points relative to
/// each stroke's block, and the section to store beside it.
///
/// # Errors
///
/// Fails when the arguments are not a page, blocks and fingerprints.
#[wasm_bindgen(
    js_name = inkAnchorPage,
    unchecked_return_type = "{ page: B.InkPage; section: B.FlowSection }"
)]
pub fn ink_anchor_page_js(
    #[wasm_bindgen(unchecked_param_type = "object")] page: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] blocks: JsValue,
    hashes: &[u32],
) -> Result<JsValue, JsError> {
    let (page, section) = flow_page::anchor_page(
        &from::<InkPage>(page)?,
        &from::<Vec<Block>>(blocks)?,
        hashes,
    );
    js(&AnchoredPage { page, section })
}

/// [`place_page`](flow_page::place_page): a stored page placed on the current layout.
///
/// # Errors
///
/// Fails when the arguments are not a page, stroke blocks and blocks.
#[wasm_bindgen(js_name = inkPlacePage, unchecked_return_type = "B.InkPage")]
pub fn ink_place_page_js(
    #[wasm_bindgen(unchecked_param_type = "object")] page: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly (number | null)[]")] stroke_blocks: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] blocks: JsValue,
) -> Result<JsValue, JsError> {
    js(&flow_page::place_page(
        &from::<InkPage>(page)?,
        &from::<Vec<Option<u32>>>(stroke_blocks)?,
        &from::<Vec<Block>>(blocks)?,
    ))
}

/// [`reanchor_section`](flow_page::reanchor_section): a stored section moved onto the
/// blocks the note has now.
///
/// # Errors
///
/// Fails when `section` is not a flow section.
#[wasm_bindgen(js_name = inkReanchorSection, unchecked_return_type = "B.FlowSection")]
pub fn ink_reanchor_section_js(
    #[wasm_bindgen(unchecked_param_type = "B.FlowSection")] section: JsValue,
    hashes: &[u32],
) -> Result<JsValue, JsError> {
    js(&flow_page::reanchor_section(
        &from::<FlowSection>(section)?,
        hashes,
    ))
}

/// [`markdown_blocks`](flow_blocks::markdown_blocks): a note's text split into
/// the top-level markdown blocks ink anchors to.
///
/// # Errors
///
/// Fails only if the list cannot be handed to JavaScript.
#[wasm_bindgen(js_name = inkMarkdownBlocks, unchecked_return_type = "string[]")]
pub fn ink_markdown_blocks_js(text: &str) -> Result<JsValue, JsError> {
    js(&flow_blocks::markdown_blocks(text))
}

/// [`column_blocks`](flow_layout::column_blocks): each block's place on the
/// column of stacked sheets.
///
/// # Errors
///
/// Fails when the arguments are not page blocks and page breaks.
#[wasm_bindgen(js_name = inkColumnBlocks, unchecked_return_type = "B.Block[]")]
pub fn ink_column_blocks_js(
    #[wasm_bindgen(unchecked_param_type = "readonly B.PageBlock[]")] blocks: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly B.PageBreak[]")] breaks: JsValue,
    sheet_height: f64,
    pad_top: f64,
    left: f64,
) -> Result<JsValue, JsError> {
    js(&flow_layout::column_blocks(
        &from::<Vec<PageBlock>>(blocks)?,
        &from::<Vec<PageBreak>>(breaks)?,
        sheet_height,
        pad_top,
        left,
    ))
}

/// [`ink_bottoms`](flow_layout::ink_bottoms): the lowest point of each block's ink.
///
/// # Errors
///
/// Fails when the arguments are not a page and stroke blocks.
#[wasm_bindgen(js_name = inkBlockInkBottoms, unchecked_return_type = "number[]")]
pub fn ink_block_ink_bottoms_js(
    #[wasm_bindgen(unchecked_param_type = "object")] page: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly (number | null)[]")] stroke_blocks: JsValue,
    block_count: usize,
) -> Result<JsValue, JsError> {
    js(&flow_layout::ink_bottoms(
        &from::<InkPage>(page)?,
        &from::<Vec<Option<u32>>>(stroke_blocks)?,
        block_count,
    ))
}

/// [`merge_sheets`](flow_layout::merge_sheets): per-sheet pages stacked into one column page.
///
/// # Errors
///
/// Fails when `sheets` is not a list of pages.
#[wasm_bindgen(js_name = inkMergeSheets, unchecked_return_type = "B.InkPage")]
pub fn ink_merge_sheets_js(
    #[wasm_bindgen(unchecked_param_type = "readonly object[]")] sheets: JsValue,
    sheet_height: f64,
) -> Result<JsValue, JsError> {
    js(&flow_layout::merge_sheets(
        &from::<Vec<InkPage>>(sheets)?,
        sheet_height,
    ))
}

/// [`split_column`](flow_layout::split_column): a column page cut into sheets.
///
/// # Errors
///
/// Fails when `column` is not a page.
#[wasm_bindgen(js_name = inkSplitColumn, unchecked_return_type = "B.InkPage[]")]
pub fn ink_split_column_js(
    #[wasm_bindgen(unchecked_param_type = "object")] column: JsValue,
    sheet_height: f64,
    count: usize,
) -> Result<JsValue, JsError> {
    js(&flow_layout::split_column(
        &from::<InkPage>(column)?,
        sheet_height,
        count,
    ))
}

/// [`ink_flow_chunk_header_bytes`](chunk_flow::ink_flow_chunk_header_bytes): the
/// header of a version 2 chunk.
#[must_use]
#[wasm_bindgen(js_name = inkFlowChunkHeaderBytes)]
pub fn ink_flow_chunk_header_bytes_js(
    body_size: u32,
    payload_size: u32,
    compressed: bool,
) -> Vec<u8> {
    chunk_flow::ink_flow_chunk_header_bytes(body_size, payload_size, compressed)
}

/// [`read_ink_flow_chunk_header`](chunk_flow::read_ink_flow_chunk_header): a
/// version 2 header.
///
/// # Errors
///
/// Fails on a header the format refuses, a version 1 one included.
#[wasm_bindgen(js_name = readInkFlowChunkHeader, unchecked_return_type = "B.InkChunkHeader")]
pub fn read_ink_flow_chunk_header_js(bytes: &[u8]) -> Result<JsValue, JsError> {
    js(&chunk_flow::read_ink_flow_chunk_header(bytes).map_err(|error| JsError::new(&error))?)
}

/// [`sheets_from_chunks`](flow_note::sheets_from_chunks): the sheets to show
/// from a flowing note's stored chunks.
///
/// # Errors
///
/// Fails when the arguments are not stored sheets and blocks.
#[wasm_bindgen(js_name = inkSheetsFromChunks, unchecked_return_type = "B.InkPage[]")]
pub fn ink_sheets_from_chunks_js(
    #[wasm_bindgen(unchecked_param_type = "readonly { page: object; section: B.FlowSection }[]")]
    chunks: JsValue,
    hashes: &[u32],
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] blocks: JsValue,
    sheet_height: f64,
    count: usize,
) -> Result<JsValue, JsError> {
    js(&flow_note::sheets_from_chunks(
        &from::<Vec<StoredSheet>>(chunks)?,
        hashes,
        &from::<Vec<Block>>(blocks)?,
        sheet_height,
        count,
    ))
}

/// [`chunks_from_sheets`](flow_note::chunks_from_sheets): the chunks to store
/// for a flowing note's sheets.
///
/// # Errors
///
/// Fails when the arguments are not pages and blocks.
#[wasm_bindgen(
    js_name = inkChunksFromSheets,
    unchecked_return_type = "{ page: B.InkPage; section: B.FlowSection }[]"
)]
pub fn ink_chunks_from_sheets_js(
    #[wasm_bindgen(unchecked_param_type = "readonly object[]")] sheets: JsValue,
    #[wasm_bindgen(unchecked_param_type = "readonly B.Block[]")] blocks: JsValue,
    hashes: &[u32],
    sheet_height: f64,
) -> Result<JsValue, JsError> {
    js(&flow_note::chunks_from_sheets(
        &from::<Vec<InkPage>>(sheets)?,
        &from::<Vec<Block>>(blocks)?,
        hashes,
        sheet_height,
    ))
}

/// [`note_layout`](flow_note::note_layout): a flowing note's blocks, their
/// fingerprints and each sheet's text.
///
/// # Errors
///
/// Fails when `ink` is not stored sheets.
#[wasm_bindgen(
    js_name = inkNoteLayout,
    unchecked_return_type = "{ blocks: B.Block[]; hashes: number[]; sheets: string[] }"
)]
pub fn ink_note_layout_js(
    text: &str,
    line_rows: &[f64],
    #[wasm_bindgen(unchecked_param_type = "readonly { page: object; section: B.FlowSection }[]")]
    ink: JsValue,
    row_height: f64,
    sheet_height: f64,
    pad_top: f64,
    left: f64,
) -> Result<JsValue, JsError> {
    js(&flow_note::note_layout(
        text,
        line_rows,
        &from::<Vec<StoredSheet>>(ink)?,
        row_height,
        sheet_height,
        pad_top,
        left,
    ))
}
