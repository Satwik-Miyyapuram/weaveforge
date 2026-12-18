//! Ink: the `wf-ink` engine, re-exported so `crate::ink::*` paths stay put,
//! plus the glue that needs the rest of `wf-core` (note files, paths,
//! figures, palette, print).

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

pub use wf_ink::*;

pub mod clipboard;
pub mod figure;
pub mod flow_blocks;
pub mod flow_note;
pub mod ink_paths;
pub mod ink_print;
pub mod page_history;
pub mod page_text;
pub mod palette;
pub mod text_layer;
