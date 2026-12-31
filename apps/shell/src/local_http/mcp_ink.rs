//! Renders handwritten ink note pages (`.inkb` chunks) to PNG images for the
//! `get_ink_notes` MCP tool so multimodal AI assistants can read handwriting
//! and drawings directly via vision/OCR.

use std::io::Read;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use flate2::read::DeflateDecoder;
use serde_json::{Value, json};
use wf_core::ai::mcp_result::mcp_read_result;
use wf_core::ai::untrusted_context::UntrustedItem;
use wf_core::ink::ink_paths::{INK_CHUNK_EXT, ink_strokes_dir};
use wf_core::sync::folder_layout::WorkspaceEntityType;
use wf_core::sync::ink_note::read_ink_note_meta;
use wf_ink::chunk::{INK_CHUNK_HEADER_BYTES, read_ink_chunk_header};
use wf_ink::chunk_flow::{check_ink_flow_chunk_body, read_ink_flow_chunk_header};
use wf_ink::chunk_read::page_from_chunk_body;
use wf_ink::curve::ink_curve_at;
use wf_ink::ink_page::{INK_A4_HEIGHT, INK_A4_WIDTH, InkColour, InkPage, InkStroke, InkTool};
use wf_ink::ink_svg::{HIGHLIGHTER_ALPHA, INK_SEGMENT_SUBDIVISIONS, default_ink_svg_palette};
use wf_ink::paper::ink_page_number;

use super::mcp_call::{Ctx, placed};
use super::mcp_read::{count, random_nonce, ref_param};
use crate::vault::EntryKindPayload;

/// Maximum consecutive ink pages returned in a single `get_ink_notes` call.
pub(crate) const MAX_INK_PAGES_PER_CALL: usize = 4;

/// Maximum decompressed `.inkb` body size we will inflate (8 MiB, matching `INK_NOTE_MAX_BYTES`).
const MAX_INFLATED_BYTES: u64 = 8 * 1024 * 1024;

/// Target width in pixels for rendered PNG pages (sharp for vision/OCR while compact).
const RENDER_TARGET_WIDTH: u32 = 1200;

/// Maximum rendered height in pixels (guards very tall scrolling sheets).
const RENDER_MAX_HEIGHT: u32 = 2000;

/// `get_ink_notes`: renders one or more ink pages of a note as PNG images for AI vision/OCR.
pub(crate) fn get_ink_notes(ctx: &Ctx<'_>) -> Result<Value, String> {
    let note = ctx.find_one(
        WorkspaceEntityType::VaultPage,
        &ref_param(ctx.params, "note"),
        "note",
        None,
    )?;
    let dir = ink_strokes_dir(&note.path)?;
    let ordered_ids = ordered_chunk_ids(ctx, &note, &dir)?;
    let total = ordered_ids.len();
    let start_page = count(ctx.params, "page", 1, usize::MAX).max(1);
    if start_page > total {
        return Err(format!(
            "'{}' has {total} ink page(s); page {start_page} is past the end.",
            note.title
        ));
    }
    let span = count(ctx.params, "maxPages", 1, MAX_INK_PAGES_PER_CALL).max(1);
    let end_page = total.min(start_page.saturating_add(span).saturating_sub(1));

    let (mut summary_lines, image_blocks) =
        render_page_range(ctx, &dir, &ordered_ids, start_page, end_page)?;
    if end_page < total {
        summary_lines.push(format!(
            "Showing pages {start_page}-{end_page} of {total}; pass page={} for more.",
            end_page + 1
        ));
    }
    summary_lines.push(
        "Each attached PNG renders the raw handwriting and drawings; read them directly with vision/OCR."
            .to_owned(),
    );

    let nonce = random_nonce()?;
    let fenced = mcp_read_result(
        &[UntrustedItem {
            label: placed(&note.project, &note.path),
            text: summary_lines.join("\n"),
        }],
        None,
        None,
        &nonce,
    );

    let mut blocks = Vec::with_capacity(1 + image_blocks.len());
    blocks.push(json!({ "type": "text", "text": fenced.text }));
    blocks.extend(image_blocks);

    Ok(json!({
        "content": blocks,
        "_meta": {
            "nonce": fenced.nonce,
            "omitted": fenced.omitted,
            "truncated": fenced.truncated,
            "pagesRendered": end_page - start_page + 1,
            "totalPages": total,
        },
    }))
}

fn ordered_chunk_ids(
    ctx: &Ctx<'_>,
    note: &super::mcp_read::Entry,
    dir: &str,
) -> Result<Vec<String>, String> {
    let entries = ctx.session.list(Some(dir))?;
    let mut disk_ids: Vec<String> = entries
        .into_iter()
        .filter(|e| e.kind == EntryKindPayload::File)
        .filter_map(|e| {
            let file = e.path.rsplit('/').next().unwrap_or(&e.path);
            file.strip_suffix(INK_CHUNK_EXT).map(str::to_owned)
        })
        .collect();
    if disk_ids.is_empty() {
        return Err(format!(
            "'{}' has no ink pages on disk. Use get_note to read its Markdown text.",
            note.title
        ));
    }
    let meta = read_ink_note_meta(&note.fields);
    let mut ordered_ids: Vec<String> = Vec::with_capacity(disk_ids.len());
    for id in &meta.page_order {
        if let Some(pos) = disk_ids.iter().position(|d| d == id) {
            ordered_ids.push(disk_ids.remove(pos));
        }
    }
    disk_ids.sort_by(|a, b| {
        let na = ink_page_number(a).unwrap_or(u32::MAX);
        let nb = ink_page_number(b).unwrap_or(u32::MAX);
        na.cmp(&nb).then_with(|| a.cmp(b))
    });
    ordered_ids.extend(disk_ids);
    Ok(ordered_ids)
}

fn render_page_range(
    ctx: &Ctx<'_>,
    dir: &str,
    ordered_ids: &[String],
    start_page: usize,
    end_page: usize,
) -> Result<(Vec<String>, Vec<Value>), String> {
    let total = ordered_ids.len();
    let mut summary_lines = Vec::new();
    let mut image_blocks = Vec::new();
    for page_num in start_page..=end_page {
        let chunk_id = &ordered_ids[page_num - 1];
        let chunk_path = format!("{dir}/{chunk_id}{INK_CHUNK_EXT}");
        let Some(raw) = ctx.session.read_bytes(&chunk_path)? else {
            return Err(format!("Missing ink chunk at {chunk_path}."));
        };
        let page = decode_ink_chunk(&raw)?;
        let png_bytes = render_ink_page_png(&page)?;
        image_blocks.push(json!({
            "type": "image",
            "data": BASE64.encode(&png_bytes),
            "mimeType": "image/png",
        }));
        let mut line = format!(
            "Page {page_num} of {total} ({chunk_id}): {} stroke(s).",
            page.strokes.len()
        );
        let existing_text: Vec<&str> = page
            .lines
            .iter()
            .map(|l| l.text.trim())
            .filter(|t| !t.is_empty())
            .collect();
        if !existing_text.is_empty() {
            line.push_str("\nStored recognition hints: ");
            line.push_str(&existing_text.join(" | "));
        }
        summary_lines.push(line);
    }
    Ok((summary_lines, image_blocks))
}

/// Decodes a paged (v1/v3) or flowing (v2/v4) `.inkb` chunk into an [`InkPage`].
pub(crate) fn decode_ink_chunk(raw: &[u8]) -> Result<InkPage, String> {
    let (header, is_flow) = match read_ink_chunk_header(raw) {
        Ok(h) => (h, false),
        Err(_) => (read_ink_flow_chunk_header(raw)?, true),
    };
    let payload_end = INK_CHUNK_HEADER_BYTES
        .checked_add(header.payload_size as usize)
        .ok_or_else(|| "ink: chunk payload length overflow".to_owned())?;
    let payload = raw
        .get(INK_CHUNK_HEADER_BYTES..payload_end)
        .ok_or_else(|| "ink: chunk file is truncated".to_owned())?;

    let body: Vec<u8> = if header.compressed {
        let cap = u64::from(header.body_size).min(MAX_INFLATED_BYTES);
        let mut out = Vec::with_capacity(usize::try_from(cap).unwrap_or(0));
        let _ = DeflateDecoder::new(payload)
            .take(cap.saturating_add(1))
            .read_to_end(&mut out)
            .map_err(|err| format!("ink: failed to decompress chunk: {err}"))?;
        if out.len() as u64 > cap {
            return Err("ink: decompressed chunk exceeds header size".to_owned());
        }
        out
    } else {
        payload.to_vec()
    };

    if is_flow {
        let (base_len, _, _) = check_ink_flow_chunk_body(&body)?;
        page_from_chunk_body(&body[..base_len])
    } else {
        page_from_chunk_body(&body)
    }
}

/// Renders an [`InkPage`] onto a clean white RGB PNG for AI vision/OCR.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped positive pixel dimensions fit in u32"
)]
pub(crate) fn render_ink_page_png(page: &InkPage) -> Result<Vec<u8>, String> {
    let page_w = if page.width.is_finite() && page.width > 0.0 {
        page.width
    } else {
        INK_A4_WIDTH
    };
    let page_h = if page.height.is_finite() && page.height > 0.0 {
        page.height
    } else {
        INK_A4_HEIGHT
    };

    let scale_w = f64::from(RENDER_TARGET_WIDTH) / page_w;
    let scale_h = f64::from(RENDER_MAX_HEIGHT) / page_h;
    let scale = scale_w.min(scale_h);

    let px_w = ((page_w * scale).round() as u32).clamp(64, RENDER_TARGET_WIDTH);
    let px_h = ((page_h * scale).round() as u32).clamp(64, RENDER_MAX_HEIGHT);

    // Clean white background for maximum handwriting/diagram contrast.
    let mut rgb = vec![255_u8; (px_w as usize) * (px_h as usize) * 3];
    let palette = default_ink_svg_palette();

    // Draw highlighters first so pen strokes stay crisp on top.
    for is_highlighter_pass in [true, false] {
        for stroke in &page.strokes {
            let is_hl = stroke.tool == InkTool::Highlighter;
            if is_hl != is_highlighter_pass {
                continue;
            }
            let color = stroke_rgb(stroke.colour, &palette);
            let alpha = if is_hl { HIGHLIGHTER_ALPHA } else { 1.0 };
            let radius = ((stroke.width.max(1.0) * scale) * 0.5).max(0.8);
            draw_stroke(&mut rgb, px_w, px_h, stroke, scale, radius, color, alpha);
        }
    }

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, px_w, px_h);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|err| format!("ink: failed to write PNG header: {err}"))?;
        writer
            .write_image_data(&rgb)
            .map_err(|err| format!("ink: failed to encode PNG data: {err}"))?;
    }
    Ok(out)
}

#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped 0..=255 RGB channel fits in u8"
)]
fn stroke_rgb(colour: InkColour, palette: &wf_ink::ink_svg::InkSvgPalette) -> [u8; 3] {
    let key = match colour {
        InkColour::Text => "text",
        InkColour::Accent => "accent",
        InkColour::Warn => "warn",
        InkColour::Good => "good",
        InkColour::Info => "info",
        InkColour::Danger => "danger",
        InkColour::Yellow => "yellow",
        InkColour::Red => "red",
        InkColour::Green => "green",
        InkColour::Blue => "blue",
        InkColour::Purple => "purple",
        InkColour::Pink => "pink",
        InkColour::Orange => "orange",
        InkColour::Grey => "grey",
    };
    let [r, g, b] = palette.get(key).copied().unwrap_or([0.13, 0.14, 0.16]);
    [
        (r.clamp(0.0, 1.0) * 255.0).round() as u8,
        (g.clamp(0.0, 1.0) * 255.0).round() as u8,
        (b.clamp(0.0, 1.0) * 255.0).round() as u8,
    ]
}

#[allow(
    clippy::too_many_arguments,
    clippy::cast_precision_loss,
    reason = "internal rasterizer helper with small subdivision counts"
)]
fn draw_stroke(
    rgb: &mut [u8],
    w: u32,
    h: u32,
    stroke: &InkStroke,
    scale: f64,
    radius: f64,
    color: [u8; 3],
    alpha: f64,
) {
    let count = stroke.points.len() / 2;
    if count == 0 {
        return;
    }
    if count == 1 {
        let x = stroke.points[0] * scale;
        let y = stroke.points[1] * scale;
        draw_capsule(rgb, w, h, x, y, x, y, radius, color, alpha);
        return;
    }
    let xs: Vec<f64> = stroke.points.iter().step_by(2).copied().collect();
    let ys: Vec<f64> = stroke.points.iter().skip(1).step_by(2).copied().collect();
    let mut prev_x = xs[0] * scale;
    let mut prev_y = ys[0] * scale;
    let spans = count - 1;
    let subdiv = INK_SEGMENT_SUBDIVISIONS.max(1);
    for span in 0..spans {
        for step in 1..=subdiv {
            let t = (step as f64) / (subdiv as f64);
            let (nx, ny) = ink_curve_at(&xs, &ys, span, t);
            let cx = nx * scale;
            let cy = ny * scale;
            draw_capsule(rgb, w, h, prev_x, prev_y, cx, cy, radius, color, alpha);
            prev_x = cx;
            prev_y = cy;
        }
    }
}

/// Anti-aliased round-cap line segment rasterizer.
#[allow(
    clippy::too_many_arguments,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_possible_wrap,
    reason = "rasterizer pixel bounds are clamped to 0..=2000 and RGB to 0..=255"
)]
fn draw_capsule(
    rgb: &mut [u8],
    w: u32,
    h: u32,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    radius: f64,
    color: [u8; 3],
    alpha: f64,
) {
    let pad = radius + 1.5;
    let min_x = ((x0.min(x1) - pad).floor() as i32).max(0) as u32;
    let max_x = ((x0.max(x1) + pad).ceil() as i32).min(w as i32 - 1);
    let min_y = ((y0.min(y1) - pad).floor() as i32).max(0) as u32;
    let max_y = ((y0.max(y1) + pad).ceil() as i32).min(h as i32 - 1);
    if max_x < min_x as i32 || max_y < min_y as i32 {
        return;
    }
    let dx = x1 - x0;
    let dy = y1 - y0;
    let len_sq = dx * dx + dy * dy;

    for py in min_y..=(max_y as u32) {
        let fy = f64::from(py) + 0.5;
        for px in min_x..=(max_x as u32) {
            let fx = f64::from(px) + 0.5;
            let t = if len_sq > 1e-9 {
                (((fx - x0) * dx + (fy - y0) * dy) / len_sq).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let cx = x0 + dx * t;
            let cy = y0 + dy * t;
            let dist = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
            let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }
            let a = (cov * alpha).clamp(0.0, 1.0);
            let idx = ((py as usize) * (w as usize) + (px as usize)) * 3;
            for c in 0..3 {
                let dst = f64::from(rgb[idx + c]);
                let src = f64::from(color[c]);
                rgb[idx + c] = (src * a + dst * (1.0 - a)).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use flate2::Compression;
    use flate2::write::DeflateEncoder;
    use wf_ink::chunk::{encode_ink_chunk_body, ink_chunk_header_bytes};
    use wf_ink::ink_page::{InkLineRecord, InkStrokeInput, blank_ink_page, make_ink_stroke};
    use wf_ink::paper::InkPaper;

    use super::*;

    fn sample_page() -> InkPage {
        let mut page = blank_ink_page(InkPaper::Blank);
        page.strokes.push(make_ink_stroke(InkStrokeInput {
            points: vec![200.0, 200.0, 600.0, 220.0, 1000.0, 200.0],
            pressures: Some(vec![128.0, 128.0, 128.0]),
            width: Some(12.0),
            tool: Some(InkTool::Pen),
            colour: Some(InkColour::Text),
            t0: Some(0.0),
            shape: None,
            line_index: Some(0.0),
        }));
        page.strokes.push(make_ink_stroke(InkStrokeInput {
            points: vec![200.0, 400.0, 900.0, 400.0],
            pressures: Some(vec![128.0, 128.0]),
            width: Some(40.0),
            tool: Some(InkTool::Highlighter),
            colour: Some(InkColour::Yellow),
            t0: Some(10.0),
            shape: None,
            line_index: None,
        }));
        page.lines.push(InkLineRecord {
            stroke_start: 0.0,
            stroke_count: 1.0,
            y_min: 190.0,
            y_max: 230.0,
            text: "E = mc^2".to_owned(),
            confidence: 0.9,
        });
        page
    }

    #[test]
    fn decodes_raw_and_deflate_chunks_and_renders_valid_png() {
        let page = sample_page();
        let body = encode_ink_chunk_body(&page).expect("encode body");

        let body_len = u32::try_from(body.len()).expect("body len fits u32");
        // Raw chunk
        let mut raw_chunk = ink_chunk_header_bytes(body_len, body_len, false);
        raw_chunk.extend_from_slice(&body);
        let decoded_raw = decode_ink_chunk(&raw_chunk).expect("decode raw");
        assert_eq!(decoded_raw.strokes.len(), 2);

        // Deflate-raw compressed chunk
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&body).expect("deflate write");
        let packed = enc.finish().expect("deflate finish");
        let packed_len = u32::try_from(packed.len()).expect("packed len fits u32");
        let mut cmp_chunk = ink_chunk_header_bytes(body_len, packed_len, true);
        cmp_chunk.extend_from_slice(&packed);
        let decoded_cmp = decode_ink_chunk(&cmp_chunk).expect("decode compressed");
        assert_eq!(decoded_cmp.strokes.len(), 2);

        // PNG render
        let png_bytes = render_ink_page_png(&decoded_cmp).expect("render png");
        assert_eq!(&png_bytes[0..8], b"\x89PNG\r\n\x1a\n");
        let decoder = png::Decoder::new(std::io::Cursor::new(&png_bytes));
        let mut reader = decoder.read_info().expect("read png info");
        let mut pixels = vec![0_u8; reader.output_buffer_size().expect("buf size")];
        let info = reader.next_frame(&mut pixels).expect("decode png");
        assert!(info.width >= 600);
        assert!(info.height >= 600);
        // Must have drawn non-white ink pixels
        assert!(pixels.iter().any(|&p| p < 200));
    }
}
