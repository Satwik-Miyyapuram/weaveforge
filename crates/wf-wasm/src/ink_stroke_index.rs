//! The page's stroke index for JavaScript (wf-core `ink::stroke_index`). The tree
//! lives here; JS hands it the live strokes' boxes at a rebuild and the page
//! buffer's liveness flags (one byte per stroke, 1 = alive) at each query.
//!
//! A box crosses the boundary as four numbers `[minX, minY, maxX, maxY]`.

use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::ink::page_buffer::{Bounds, EMPTY_BOUNDS};
use wf_core::ink::stroke_index::StrokeIndex;

fn bounds_from(values: &[f64]) -> Bounds {
    match values {
        [a, b, c, d, ..] => [*a, *b, *c, *d],
        _ => EMPTY_BOUNDS,
    }
}

/// [`StrokeIndex`]: an R-tree over the stroke bounds of one page.
#[wasm_bindgen]
pub struct InkStrokeIndex {
    inner: StrokeIndex,
}

#[wasm_bindgen]
impl InkStrokeIndex {
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> InkStrokeIndex {
        InkStrokeIndex {
            inner: StrokeIndex::new(),
        }
    }

    /// Builds the tree from the live, non-empty strokes: `ids[i]` is a stroke index
    /// and `boxes[4 * i..4 * i + 4]` its bounds.
    pub fn rebuild(&mut self, ids: &[u32], boxes: &[f64]) {
        self.inner.rebuild(ids, boxes);
    }

    /// Drops the tree, for a page reloaded, compacted or moved.
    pub fn invalidate(&mut self) {
        self.inner.invalidate();
    }

    /// Whether a tree exists. An empty page never has one.
    #[must_use]
    #[wasm_bindgen(getter)]
    pub fn ready(&self) -> bool {
        self.inner.ready()
    }

    /// Leaves in the tree, dead strokes included.
    #[must_use]
    #[wasm_bindgen(getter)]
    pub fn size(&self) -> usize {
        self.inner.size()
    }

    /// Rebuilds performed.
    #[must_use]
    #[wasm_bindgen(getter)]
    pub fn rebuilds(&self) -> u32 {
        self.inner.rebuilds()
    }

    /// Leaves the last query's tree search returned, before the liveness filter.
    #[must_use]
    #[wasm_bindgen(getter, js_name = lastVisited)]
    pub fn last_visited(&self) -> usize {
        self.inner.last_visited()
    }

    /// Live strokes whose bounds meet `query` grown by `slack`.
    #[must_use]
    #[wasm_bindgen(js_name = nearBox)]
    pub fn near_box(&mut self, query: &[f64], slack: f64, alive: &[u8]) -> Vec<u32> {
        self.inner.near_box(bounds_from(query), slack, alive)
    }

    /// Live strokes whose bounds are within `radius` of a point.
    #[must_use]
    #[wasm_bindgen(js_name = nearPoint)]
    pub fn near_point(&mut self, x: f64, y: f64, radius: f64, alive: &[u8]) -> Vec<u32> {
        self.inner.near_point(x, y, radius, alive)
    }

    /// Live strokes near the segment `(x0, y0)`–`(x1, y1)`.
    #[must_use]
    #[wasm_bindgen(js_name = nearSegment)]
    pub fn near_segment(
        &mut self,
        x0: f64,
        y0: f64,
        x1: f64,
        y1: f64,
        radius: f64,
        alive: &[u8],
    ) -> Vec<u32> {
        self.inner.near_segment([x0, y0], [x1, y1], radius, alive)
    }

    /// Live strokes whose bounds contain a point, within `slack`.
    #[must_use]
    pub fn containing(&mut self, x: f64, y: f64, slack: f64, alive: &[u8]) -> Vec<u32> {
        self.inner.containing(x, y, slack, alive)
    }
}

impl Default for InkStrokeIndex {
    fn default() -> Self {
        Self::new()
    }
}
