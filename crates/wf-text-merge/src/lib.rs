//! Line diff and three-way merge for note bodies, ported from WeaveForge's
//! TypeScript: [`text_diff`] finds the changed hunks and writes git-style
//! conflict markers, [`text_merge`] merges two edited copies of one base.

pub mod text_diff;
pub mod text_merge;
