//! Which strokes are near a point: a packed Hilbert R-tree over the page's stroke
//! bounds, and the tombstones that let it stay still while the eraser runs.
//!
//! §6.2.4 is the whole design. Two decisions make it work, both reactions to a
//! measured failure:
//!
//! 1. **A packed Hilbert R-tree, not a uniform grid.** A 10 mm grid on a dense page
//!    left mean 785 / max 1 623 strokes per occupied cell (§11.3.7): it did not
//!    index anything. A grid has a cell size to mistune; an R-tree does not, and it
//!    holds a 2 cm highlighter stroke and a 1 mm dot in the same structure.
//! 2. **Tombstones, not removal.** The tree is static: no update, no delete. An
//!    eraser sweep delivers 120–240 events a second and can remove dozens of
//!    strokes, so rebuilding per removal would re-sort every box inside the worker
//!    during the gesture. Instead the tree is fixed for the gesture, the page
//!    buffer's liveness flags say what is dead, and the rebuild happens **once, at
//!    `pointerup`**.
//!
//! [`PackedRTree`] is a port of `flatbush` 4.6.2 (ISC, node size 16) with the same
//! Hilbert sort, packing and search order, so a query returns the same strokes in
//! the same order as the TypeScript index it replaced.

use super::js_math;
use super::page_buffer::{Bounds, bounds_intersect};

/// The eraser's fallback radius, in 0.1 mm: 3 mm either side of the nib. The page
/// sends its own, `ERASER_SCREEN_RADIUS` at the current zoom.
///
/// The reader's `ERASER_RADIUS` is in PDF units and cannot be reused: the same
/// trap as the widths (§6.3).
pub const ERASER_RADIUS: f64 = 30.0;

/// Children per tree node, `flatbush`'s default.
const NODE_SIZE: usize = 16;

/// JS `x | 0` (`ToInt32`): truncate, wrap modulo 2^32, non-finite to 0.
fn to_int32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    let wrapped = x.trunc().rem_euclid(4_294_967_296.0);
    (wrapped as u32) as i32
}

/// The Hilbert curve index of `(x, y)` (the fast algorithm `flatbush` uses),
/// shifted into the signed range it stores in an `Int32Array`.
fn hilbert(x: i32, y: i32) -> i32 {
    let mut a = x ^ y;
    let mut b = 0xFFFF ^ a;
    let mut c = 0xFFFF ^ (x | y);
    let mut d = x & (y ^ 0xFFFF);

    let mut big_a = a | (b >> 1);
    let mut big_b = (a >> 1) ^ a;
    let mut big_c = c ^ ((c >> 1) ^ (b & (d >> 1)));
    let mut big_d = d ^ ((a & (c >> 1)) ^ (d >> 1));

    a = (big_a & (big_a >> 2)) ^ (big_b & (big_b >> 2));
    b = (big_a & (big_b >> 2)) ^ (big_b & ((big_a ^ big_b) >> 2));
    c = big_c ^ ((big_a & (big_c >> 2)) ^ (big_b & (big_d >> 2)));
    d = big_d ^ ((big_b & (big_c >> 2)) ^ ((big_a ^ big_b) & (big_d >> 2)));

    big_a = (a & (a >> 4)) ^ (b & (b >> 4));
    big_b = (a & (b >> 4)) ^ (b & ((a ^ b) >> 4));
    big_c = c ^ ((a & (c >> 4)) ^ (b & (d >> 4)));
    big_d = d ^ ((b & (c >> 4)) ^ ((a ^ b) & (d >> 4)));

    c = big_c ^ ((big_a & (big_c >> 8)) ^ (big_b & (big_d >> 8)));
    d = big_d ^ ((big_b & (big_c >> 8)) ^ ((big_a ^ big_b) & (big_d >> 8)));

    c ^= c >> 1;
    d ^= d >> 1;
    a = x ^ y;
    b = d | (0xFFFF ^ (a | c));

    a = (a | a.wrapping_shl(8)) & 0x00FF_00FF;
    a = (a | a.wrapping_shl(4)) & 0x0F0F_0F0F;
    a = (a | a.wrapping_shl(2)) & 0x3333_3333;
    a = (a | a.wrapping_shl(1)) & 0x5555_5555;

    b = (b | b.wrapping_shl(8)) & 0x00FF_00FF;
    b = (b | b.wrapping_shl(4)) & 0x0F0F_0F0F;
    b = (b | b.wrapping_shl(2)) & 0x3333_3333;
    b = (b | b.wrapping_shl(1)) & 0x5555_5555;

    // JS `(v >>> 0) - 0x80000000`: the unsigned value moved down by 2^31.
    ((b.wrapping_shl(1) | a) as u32 ^ 0x8000_0000) as i32
}

/// `flatbush`'s quicksort: sorts only down to node-sized blocks, carrying each
/// item's box and index along with its Hilbert value.
fn sort(values: &mut [i32], boxes: &mut [f64], indices: &mut [u32], left: usize, right: usize) {
    let mut stack = vec![left, right];
    while let (Some(r), Some(l)) = (stack.pop(), stack.pop()) {
        if r - l <= NODE_SIZE && l / NODE_SIZE >= r / NODE_SIZE {
            continue;
        }
        let a = values[l];
        let b = values[(l + r) >> 1];
        let c = values[r];
        let pivot = if (a > b) != (a > c) {
            a
        } else if (b < a) != (b < c) {
            b
        } else {
            c
        };
        // Hoare partition; JS starts at `l - 1`, which wraps here when `l` is 0.
        let mut i = l.wrapping_sub(1);
        let mut j = r + 1;
        loop {
            i = i.wrapping_add(1);
            while values[i] < pivot {
                i += 1;
            }
            j -= 1;
            while values[j] > pivot {
                j -= 1;
            }
            if i >= j {
                break;
            }
            values.swap(i, j);
            for k in 0..4 {
                boxes.swap(4 * i + k, 4 * j + k);
            }
            indices.swap(i, j);
        }
        stack.extend([l, j, j + 1, r]);
    }
}

/// A static packed Hilbert R-tree over boxes, a port of `flatbush`.
#[derive(Debug, Clone)]
pub struct PackedRTree {
    num_items: usize,
    /// Leaf boxes (sorted), then each level's node boxes: four numbers per entry.
    boxes: Vec<f64>,
    /// Per entry: the item index for a leaf, the first child's box offset for a node.
    indices: Vec<u32>,
    /// The end offset (in `boxes`) of each level, leaves first.
    level_bounds: Vec<usize>,
}

impl PackedRTree {
    /// Builds the tree. `item_boxes` holds `[minX, minY, maxX, maxY]` per item, and
    /// an item's index is its position. No items gives `None`, as `flatbush`
    /// refuses an empty tree.
    #[must_use]
    pub fn new(item_boxes: &[f64]) -> Option<Self> {
        let num_items = item_boxes.len() / 4;
        if num_items == 0 {
            return None;
        }
        let mut n = num_items;
        let mut num_nodes = n;
        let mut level_bounds = vec![n * 4];
        loop {
            n = n.div_ceil(NODE_SIZE);
            num_nodes += n;
            level_bounds.push(num_nodes * 4);
            if n == 1 {
                break;
            }
        }

        let mut boxes = vec![0.0; num_nodes * 4];
        let mut indices = vec![0u32; num_nodes];
        let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
        let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
        for (i, b) in item_boxes[..num_items * 4]
            .as_chunks::<4>()
            .0
            .iter()
            .enumerate()
        {
            indices[i] = i as u32;
            boxes[4 * i..4 * i + 4].copy_from_slice(b);
            if b[0] < min_x {
                min_x = b[0];
            }
            if b[1] < min_y {
                min_y = b[1];
            }
            if b[2] > max_x {
                max_x = b[2];
            }
            if b[3] > max_y {
                max_y = b[3];
            }
        }

        let mut tree = Self {
            num_items,
            boxes,
            indices,
            level_bounds,
        };
        if num_items <= NODE_SIZE {
            // One node: no sort, only the root box.
            let pos = num_items * 4;
            tree.boxes[pos..pos + 4].copy_from_slice(&[min_x, min_y, max_x, max_y]);
        } else {
            tree.pack([min_x, min_y, max_x, max_y]);
        }
        Some(tree)
    }

    /// Sorts the leaves along the Hilbert curve, then builds each level's parents
    /// bottom-up, one per block of [`NODE_SIZE`] children.
    fn pack(&mut self, extent: Bounds) {
        let [min_x, min_y, max_x, max_y] = extent;
        let n = self.num_items;
        // JS `(a - b) || 1`: a zero or NaN span becomes 1.
        let span = |v: f64| if v == 0.0 || v.is_nan() { 1.0 } else { v };
        let hilbert_max = f64::from(u16::MAX);
        let sx = hilbert_max / span(max_x - min_x);
        let sy = hilbert_max / span(max_y - min_y);
        let mut values: Vec<i32> = self.boxes[..n * 4]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| {
                let x = to_int32(sx * ((b[0] + b[2]) / 2.0 - min_x));
                let y = to_int32(sy * ((b[1] + b[3]) / 2.0 - min_y));
                hilbert(x, y)
            })
            .collect();
        sort(&mut values, &mut self.boxes, &mut self.indices, 0, n - 1);

        let mut pos = n * 4;
        let mut read = 0;
        for level in 0..self.level_bounds.len() - 1 {
            let end = self.level_bounds[level];
            while read < end {
                let node_index = read;
                let mut node = [
                    self.boxes[read],
                    self.boxes[read + 1],
                    self.boxes[read + 2],
                    self.boxes[read + 3],
                ];
                read += 4;
                let mut children = 1;
                while children < NODE_SIZE && read < end {
                    node[0] = js_math::min(node[0], self.boxes[read]);
                    node[1] = js_math::min(node[1], self.boxes[read + 1]);
                    node[2] = js_math::max(node[2], self.boxes[read + 2]);
                    node[3] = js_math::max(node[3], self.boxes[read + 3]);
                    read += 4;
                    children += 1;
                }
                self.indices[pos >> 2] = node_index as u32;
                self.boxes[pos..pos + 4].copy_from_slice(&node);
                pos += 4;
            }
        }
    }

    /// Items in the tree.
    #[must_use]
    pub fn len(&self) -> usize {
        self.num_items
    }

    /// Never true: an empty tree is not built.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.num_items == 0
    }

    /// Item indices whose boxes meet `[min_x, min_y, max_x, max_y]`, touching
    /// included, in `flatbush`'s order.
    #[must_use]
    pub fn search(&self, query: Bounds) -> Vec<u32> {
        let [min_x, min_y, max_x, max_y] = query;
        let num_items4 = self.num_items * 4;
        let mut node_index = self.boxes.len() - 4;
        let mut level = self.level_bounds.len() - 1;
        let mut queue: Vec<usize> = Vec::new();
        let mut results = Vec::new();
        let mut contained = false;

        loop {
            let end = (node_index + NODE_SIZE * 4).min(self.level_bounds[level]);
            let is_node = node_index >= num_items4;

            if contained {
                self.collect_contained(node_index, end, level, &mut results);
            } else {
                for pos in (node_index..end).step_by(4) {
                    let x0 = self.boxes[pos];
                    if max_x < x0 {
                        continue;
                    }
                    let y0 = self.boxes[pos + 1];
                    if max_y < y0 {
                        continue;
                    }
                    let x1 = self.boxes[pos + 2];
                    if min_x > x1 {
                        continue;
                    }
                    let y1 = self.boxes[pos + 3];
                    if min_y > y1 {
                        continue;
                    }
                    let index = self.indices[pos >> 2];
                    if is_node {
                        // A node wholly inside the query is flagged in its low bit
                        // (box offsets are multiples of 4).
                        let inside = min_x <= x0 && min_y <= y0 && max_x >= x1 && max_y >= y1;
                        queue.push(index as usize | usize::from(inside));
                        queue.push(level - 1);
                    } else {
                        results.push(index);
                    }
                }
            }

            let (Some(next_level), Some(next)) = (queue.pop(), queue.pop()) else {
                break;
            };
            level = next_level;
            contained = next & 1 == 1;
            node_index = next & !1;
        }
        results
    }

    /// Every leaf under a run of nodes wholly inside the query. The packed tree
    /// keeps them in one contiguous run of the leaf level, so this sweeps it
    /// without box tests.
    fn collect_contained(
        &self,
        node_index: usize,
        end: usize,
        level: usize,
        results: &mut Vec<u32>,
    ) {
        let mut pos = node_index;
        for _ in 0..level {
            pos = self.indices[pos >> 2] as usize;
        }
        // u64: 16^level overflows a 32-bit usize on deep trees.
        let span = (end - node_index) as u64 * (NODE_SIZE as u64).saturating_pow(level as u32);
        let leaf_end = (pos as u64)
            .saturating_add(span)
            .min((self.num_items * 4) as u64) as usize;
        while pos < leaf_end {
            results.push(self.indices[pos >> 2]);
            pos += 4;
        }
    }
}

/// The page's stroke index: an R-tree over the bounds of the strokes that were
/// alive at the last rebuild. Queries take the buffer's current liveness flags, so
/// an erase shows at once without touching the tree.
#[derive(Debug, Clone, Default)]
pub struct StrokeIndex {
    tree: Option<PackedRTree>,
    /// The stroke index of each tree item.
    ids: Vec<u32>,
    /// Each tree item's box, four numbers per item, in item order.
    boxes: Vec<f64>,
    rebuilds: u32,
    last_visited: usize,
}

impl StrokeIndex {
    /// An index with nothing built yet.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Builds the tree from the live, non-empty strokes: `ids[i]` is a stroke index
    /// and `boxes[4 * i..4 * i + 4]` its bounds. The only place that allocates.
    /// Unequal lengths keep the aligned prefix.
    pub fn rebuild(&mut self, ids: &[u32], boxes: &[f64]) {
        let count = ids.len().min(boxes.len() / 4);
        self.ids = ids[..count].to_vec();
        self.boxes = boxes[..count * 4].to_vec();
        self.tree = PackedRTree::new(&self.boxes);
        self.rebuilds += 1;
    }

    /// Drops the tree, for a page reloaded, compacted or moved.
    pub fn invalidate(&mut self) {
        self.tree = None;
        self.ids.clear();
        self.boxes.clear();
    }

    /// Whether a tree exists. An empty page never has one.
    #[must_use]
    pub fn ready(&self) -> bool {
        self.tree.is_some()
    }

    /// Leaves in the tree, dead strokes included.
    #[must_use]
    pub fn size(&self) -> usize {
        self.tree.as_ref().map_or(0, PackedRTree::len)
    }

    /// Rebuilds performed; the allocation assertion counts these.
    #[must_use]
    pub fn rebuilds(&self) -> u32 {
        self.rebuilds
    }

    /// Leaves the last query's tree search returned, before the liveness filter.
    #[must_use]
    pub fn last_visited(&self) -> usize {
        self.last_visited
    }

    /// Strokes whose bounds meet `query` grown by `slack`, skipping any whose
    /// `alive[stroke]` is not 1, in tree order.
    pub fn near_box(&mut self, query: Bounds, slack: f64, alive: &[u8]) -> Vec<u32> {
        let Some(tree) = &self.tree else {
            return Vec::new();
        };
        let found = tree.search([
            query[0] - slack,
            query[1] - slack,
            query[2] + slack,
            query[3] + slack,
        ]);
        self.last_visited = found.len();
        found
            .into_iter()
            .filter_map(|leaf| {
                let leaf = leaf as usize;
                let id = self.ids[leaf];
                if alive.get(id as usize) != Some(&1) {
                    return None;
                }
                let b = &self.boxes[4 * leaf..4 * leaf + 4];
                bounds_intersect([b[0], b[1], b[2], b[3]], query, slack).then_some(id)
            })
            .collect()
    }

    /// Strokes whose bounds are within `radius` of a point. A filter, not an
    /// answer: a stroke's box holds many places the stroke is not, so the caller
    /// still hit-tests the path.
    pub fn near_point(&mut self, x: f64, y: f64, radius: f64, alive: &[u8]) -> Vec<u32> {
        self.near_box([x - radius, y - radius, x + radius, y + radius], 0.0, alive)
    }

    /// Strokes near a swept segment, what an eraser drag queries: the box round
    /// the segment keeps a fast sweep continuous between digitiser events.
    pub fn near_segment(
        &mut self,
        from: [f64; 2],
        to: [f64; 2],
        radius: f64,
        alive: &[u8],
    ) -> Vec<u32> {
        self.near_box(
            [
                js_math::min(from[0], to[0]) - radius,
                js_math::min(from[1], to[1]) - radius,
                js_math::max(from[0], to[0]) + radius,
                js_math::max(from[1], to[1]) + radius,
            ],
            0.0,
            alive,
        )
    }

    /// Strokes whose bounds contain a point, within `slack`.
    pub fn containing(&mut self, x: f64, y: f64, slack: f64, alive: &[u8]) -> Vec<u32> {
        self.near_box([x - slack, y - slack, x + slack, y + slack], 0.0, alive)
    }
}

#[cfg(test)]
mod tests {
    use super::{PackedRTree, StrokeIndex, hilbert, to_int32};

    #[test]
    fn to_int32_wraps_like_js() {
        assert_eq!(to_int32(f64::NAN), 0);
        assert_eq!(to_int32(f64::INFINITY), 0);
        assert_eq!(to_int32(-1.7), -1);
        assert_eq!(to_int32(65_535.9), 65_535);
        assert_eq!(to_int32(4_294_967_297.0), 1);
        assert_eq!(to_int32(2_147_483_648.0), i32::MIN);
    }

    #[test]
    fn hilbert_starts_at_the_origin() {
        assert_eq!(hilbert(0, 0), i32::MIN);
        assert!(hilbert(0, 0) < hilbert(0, 1));
    }

    #[test]
    fn an_empty_page_builds_no_tree() {
        assert!(PackedRTree::new(&[]).is_none());
        let mut index = StrokeIndex::new();
        index.rebuild(&[], &[]);
        assert!(!index.ready());
        assert_eq!(index.rebuilds(), 1);
        assert_eq!(index.size(), 0);
        assert!(index.near_point(0.0, 0.0, 10.0, &[]).is_empty());
    }

    #[test]
    fn search_finds_exactly_the_meeting_boxes() {
        let mut boxes = Vec::new();
        for i in 0..1000 {
            let x = f64::from(i % 40) * 10.0;
            let y = f64::from(i / 40) * 10.0;
            boxes.extend([x, y, x + 5.0, y + 5.0]);
        }
        let tree = PackedRTree::new(&boxes).expect("tree");
        for query in [
            [12.0, 12.0, 31.0, 31.0],
            [-1.0, -1.0, 500.0, 500.0],
            [5.0, 5.0, 5.0, 5.0],
        ] {
            let mut found = tree.search(query);
            found.sort_unstable();
            let want: Vec<u32> = (0..1000u32)
                .filter(|&i| {
                    let b = &boxes[i as usize * 4..i as usize * 4 + 4];
                    b[0] <= query[2] && b[2] >= query[0] && b[1] <= query[3] && b[3] >= query[1]
                })
                .collect();
            assert_eq!(found, want, "{query:?}");
        }
    }

    #[test]
    fn dead_strokes_are_skipped_without_a_rebuild() {
        let mut index = StrokeIndex::new();
        index.rebuild(&[3, 9], &[0.0, 0.0, 10.0, 10.0, 5.0, 5.0, 15.0, 15.0]);
        let mut alive = vec![0u8; 10];
        alive[3] = 1;
        alive[9] = 1;
        let mut both = index.containing(7.0, 7.0, 0.0, &alive);
        both.sort_unstable();
        assert_eq!(both, vec![3, 9]);
        alive[9] = 0;
        assert_eq!(index.containing(7.0, 7.0, 0.0, &alive), vec![3]);
        assert_eq!(index.rebuilds(), 1);
    }

    #[test]
    fn slack_grows_the_query_box() {
        let mut index = StrokeIndex::new();
        index.rebuild(&[5], &[12.0, 0.0, 14.0, 2.0]);
        let alive = [0, 0, 0, 0, 0, 1];
        assert!(
            index
                .near_box([0.0, 0.0, 10.0, 10.0], 0.0, &alive)
                .is_empty()
        );
        assert_eq!(index.near_box([0.0, 0.0, 10.0, 10.0], 2.0, &alive), vec![5]);
    }

    #[test]
    fn invalidate_drops_the_tree() {
        let mut index = StrokeIndex::new();
        index.rebuild(&[0], &[0.0, 0.0, 1.0, 1.0]);
        assert!(index.ready());
        index.invalidate();
        assert!(!index.ready());
        assert_eq!(index.size(), 0);
    }
}
