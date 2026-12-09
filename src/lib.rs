//! Ink engine: smoothing, curves, nib widths, zoom, the live stroke packer,
//! the stored chunk format and page layout. No I/O.
//!
//! It began as a faithful port of WeaveForge's TypeScript ink code; the
//! `packages/...` and `apps/web/...` paths in module docs name those files in
//! the WeaveForge repo. In WeaveForge, `wf-core` adds the workspace glue (note
//! files, paths, figures, print) and re-exports this crate as `wf_core::ink`.
#![forbid(unsafe_code)]
// A port of JS number code: `!(x > 0.0)` keeps the TS NaN handling, and index
// casts mirror JS numbers used as indices, all bounded by slice lengths.
#![allow(
    clippy::neg_cmp_op_on_partial_ord,
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    clippy::cast_lossless
)]

pub mod chunk;
pub mod chunk_flow;
pub mod chunk_read;
pub mod clip_to_area;
pub mod curve;
pub mod decode;
pub mod eraser_sweep;
pub mod flow;
pub mod flow_layout;
pub mod flow_page;
pub mod freedraw;
pub mod hit_test;
pub mod ink_engine;
pub mod ink_page;
// JS `Math` and text rules live in wf-js-parity, shared with other crates.
pub use wf_js_parity::{js_math, js_text};
pub mod page_background;
pub mod page_buffer;
pub mod pdf_pages;
pub mod recognise;
pub mod segment;
pub mod shape_snap;
pub mod smooth;
pub mod stroke_index;
pub mod stroke_packer;
pub mod vocab_match;
pub mod width;
pub mod zoom;

/// Coordinate bound in 0.1 mm: the container stores coordinates as `Int16`.
pub const INK_COORD_LIMIT: f64 = 32767.0;
/// Points per stroke: the container stores a stroke's length as a `Uint16`.
pub const INK_STROKE_MAX_POINTS: f64 = 65_535.0;
/// Distance, in 0.1 mm, a packed stroke may stray from the drawn one.
pub const INK_PACK_TOLERANCE: f64 = 1.2;
/// Pressure deviation, out of 255, that keeps a point the centreline does not need.
pub const INK_PACK_PRESSURE_TOLERANCE: f64 = 20.0;

/// A pressure as the byte the container stores; missing or non-finite is 0.
#[must_use]
pub fn pressure_byte(pressure: Option<f64>) -> f64 {
    match pressure {
        Some(p) if p.is_finite() => js_math::max(0.0, js_math::min(255.0, js_math::round(p))),
        _ => 0.0,
    }
}

/// One stroke ready for storage: flat x,y pairs and one pressure byte per point.
/// The smoothing functions return this shape too.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PackedInkStroke {
    /// Flat x,y pairs in 0.1 mm.
    pub points: Vec<f64>,
    /// One 0-255 pressure byte per point.
    pub pressures: Vec<f64>,
}
pub mod capture;
pub mod contact_area;
pub mod gesture;
pub mod ink_svg;
pub mod native_stroke;
pub mod one_euro;
pub mod page_math;
pub mod page_scissor;
pub mod paper;
pub mod pen_pointer;
pub mod recognition_request;
pub mod render_instances;
pub mod render_strokes;
pub mod stroke_history;
pub mod trail;
pub mod worker_route;
