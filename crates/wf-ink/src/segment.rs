//! Line segmentation: a page's strokes grouped into the lines a recogniser
//! reads (§5.4). A port of `packages/core/src/ink/parts.ts`.
//!
//! Only pen strokes are segmented; highlighter and shape strokes are not writing.
//! Grouping is spatial-first with local-x baseline tracking and a second pass for
//! small diacritics/punctuation (`i`/`j` dots, `t`/`f` crossbars, periods, hyphens),
//! so pauses, delayed edits, and gentle writing slant never shatter a line.

use super::js_math;

/// Legacy idle gap constant kept for API compatibility (spatial grouping no longer
/// splits a line on thinking pauses).
pub const INK_GROUP_WINDOW_MS: f64 = 2_000.0;

/// Minimum vertical band tolerance relative to a line's median stroke height.
pub const INK_LINE_BAND_RATIO: f64 = 0.6;

/// Strokes shorter than this fraction of the page's typical letter height are
/// treated as diacritics/punctuation (`i`-dots, `t`-bars, commas, dashes) and
/// attached to the nearest line in Pass 2 so they cannot trigger new lines.
const SMALL_STROKE_RATIO: f64 = 0.35;

/// The fields of a stroke that segmentation reads.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SegmentStroke {
    /// Flat x,y pairs.
    pub points: Vec<f64>,
    /// `"pen"`, `"highlighter"`, ...; only `"pen"` is segmented.
    pub tool: String,
    /// Stroke start in ms; a missing or non-finite value falls back to the
    /// stroke's index.
    pub t0: Option<f64>,
}

/// One line: the input indices of its strokes and its `[yMin, yMax]` band.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct InkLineIndices {
    /// Indices into the input strokes, in chronological order.
    pub stroke_indices: Vec<u32>,
    /// `[yMin, yMax]` over the line's strokes.
    pub y_band: [f64; 2],
}

/// Lines top to bottom, and the line each input stroke went into (`-1` for none).
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct InkSegmentationIndices {
    /// Lines in reading order, top to bottom.
    pub lines: Vec<InkLineIndices>,
    /// The line each input stroke went into, `-1` when it was not segmented.
    pub line_of_stroke: Vec<i32>,
}

/// A stroke's vertical extent over its finite y values, or `None` when it has none.
#[must_use]
pub fn ink_stroke_band(points: &[f64]) -> Option<(f64, f64)> {
    let mut y_min = f64::INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    for &y in points.iter().skip(1).step_by(2) {
        if !y.is_finite() {
            continue;
        }
        if y < y_min {
            y_min = y;
        }
        if y > y_max {
            y_max = y;
        }
    }
    y_min.is_finite().then_some((y_min, y_max))
}

/// A stroke's 2D bounding box and polyline arc length over finite `(x, y)` pairs.
fn stroke_bounds(points: &[f64]) -> Option<(f64, f64, f64, f64, f64)> {
    let mut x_min = f64::INFINITY;
    let mut x_max = f64::NEG_INFINITY;
    let mut y_min = f64::INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    let mut path_len = 0.0;
    let mut prev: Option<(f64, f64)> = None;
    for pair in points.as_chunks::<2>().0 {
        let (x, y) = (pair[0], pair[1]);
        if !x.is_finite() || !y.is_finite() {
            continue;
        }
        if let Some((px, py)) = prev {
            path_len += (x - px).hypot(y - py);
        }
        prev = Some((x, y));
        if x < x_min {
            x_min = x;
        }
        if x > x_max {
            x_max = x;
        }
        if y < y_min {
            y_min = y;
        }
        if y > y_max {
            y_max = y;
        }
    }
    (x_min.is_finite() && y_min.is_finite()).then_some((x_min, x_max, y_min, y_max, path_len))
}

fn start_time(stroke: &SegmentStroke, index: usize) -> f64 {
    match stroke.t0 {
        Some(t0) if t0.is_finite() => t0,
        _ => index as f64,
    }
}

/// A stable sort by a finite key, as JS `sort((a, b) => key(a) - key(b))`.
fn stable_sort_by_key<T>(items: Vec<T>, key: impl Fn(&T) -> f64) -> Vec<T> {
    let mut sorted: Vec<T> = Vec::with_capacity(items.len());
    for item in items {
        let k = key(&item);
        let at = sorted.partition_point(|other| key(other) <= k);
        sorted.insert(at, item);
    }
    sorted
}

#[derive(Clone, Copy)]
struct BoxStroke {
    index: usize,
    order_pos: usize,
    x_min: f64,
    x_max: f64,
    y_min: f64,
    y_max: f64,
    x_mid: f64,
    y_mid: f64,
    height: f64,
    path_len: f64,
    is_single_point: bool,
}

struct Draft {
    /// Body strokes that define the line's baseline and height statistics.
    body: Vec<BoxStroke>,
    /// All strokes (body + attached diacritics/punctuation) in the line.
    all: Vec<BoxStroke>,
    x_min: f64,
    x_max: f64,
    y_min: f64,
    y_max: f64,
    /// Body stroke heights, kept sorted so the median is one lookup.
    heights: Vec<f64>,
}

impl Draft {
    fn from_body(s: BoxStroke) -> Self {
        Self {
            body: vec![s],
            all: vec![s],
            x_min: s.x_min,
            x_max: s.x_max,
            y_min: s.y_min,
            y_max: s.y_max,
            heights: vec![s.height],
        }
    }

    fn push_body(&mut self, s: BoxStroke) {
        self.body.push(s);
        self.all.push(s);
        self.x_min = js_math::min(self.x_min, s.x_min);
        self.x_max = js_math::max(self.x_max, s.x_max);
        self.y_min = js_math::min(self.y_min, s.y_min);
        self.y_max = js_math::max(self.y_max, s.y_max);
        insert_sorted(&mut self.heights, s.height);
    }

    fn push_mark(&mut self, s: BoxStroke) {
        self.all.push(s);
        self.x_min = js_math::min(self.x_min, s.x_min);
        self.x_max = js_math::max(self.x_max, s.x_max);
        self.y_min = js_math::min(self.y_min, s.y_min);
        self.y_max = js_math::max(self.y_max, s.y_max);
    }

    fn merge_from(&mut self, other: Self) {
        for s in other.body {
            self.push_body(s);
        }
    }

    /// Local `(y_mid, y_min, y_max)` of this line extrapolated to horizontal
    /// position `x`, computed from nearby body strokes plus a bounded linear
    /// slope so uphill/downhill handwriting on unruled pages stays one line.
    fn local_band(&self, x: f64, typical_h: f64) -> (f64, f64, f64) {
        let mut nearest: Vec<(f64, &BoxStroke)> = self
            .body
            .iter()
            .map(|b| {
                let dx = if x < b.x_min {
                    b.x_min - x
                } else if x > b.x_max {
                    x - b.x_max
                } else {
                    0.0
                };
                (dx, b)
            })
            .collect();
        nearest.sort_by(|a, b| a.0.total_cmp(&b.0));
        let window = js_math::max(8.0 * typical_h, 1.0);
        let mut picked: Vec<&BoxStroke> = nearest
            .iter()
            .take(5)
            .filter(|(dx, _)| *dx <= window)
            .map(|(_, b)| *b)
            .collect();
        if picked.is_empty() {
            picked = nearest.iter().take(3).map(|(_, b)| *b).collect();
        }
        let mut mids: Vec<f64> = picked.iter().map(|b| b.y_mid).collect();
        mids.sort_by(f64::total_cmp);
        let y_mid = median_of_sorted(&mids);
        // Use median y_min / y_max rather than raw min/max union so a single
        // tall ascender or deep descender (g/y/p/q) cannot inflate the line's
        // core vertical band and swallow an adjacent narrow-ruled line.
        let mut mins: Vec<f64> = picked.iter().map(|b| b.y_min).collect();
        mins.sort_by(f64::total_cmp);
        let y_min = median_of_sorted(&mins);
        let mut maxs: Vec<f64> = picked.iter().map(|b| b.y_max).collect();
        maxs.sort_by(f64::total_cmp);
        let y_max = median_of_sorted(&maxs);

        let slope = self.baseline_slope(typical_h);
        if slope == 0.0 {
            return (y_mid, y_min, y_max);
        }
        let mut xs: Vec<f64> = picked.iter().map(|b| b.x_mid).collect();
        xs.sort_by(f64::total_cmp);
        let x_anchor = median_of_sorted(&xs);
        // Cap extrapolation distance so distant margin notes are not dragged vertically.
        let max_extrap = js_math::max(6.0 * typical_h, 1.0);
        let dx = (x - x_anchor).clamp(-max_extrap, max_extrap);
        let shift = slope * dx;
        (y_mid + shift, y_min + shift, y_max + shift)
    }

    /// Robust Theil–Sen median pairwise slope `dy/dx` (clamped to `±0.25`, ~±14°)
    /// computed on stroke baselines (`y_max`) across pairs separated by at least
    /// `2 × line_h`. Using `y_max` rather than `y_mid` makes the estimate invariant
    /// to capitals and ascenders (`R`, `l`, `t`, `h`), while the median resists
    /// occasional descenders (`g`, `y`, `p`, `q`).
    fn baseline_slope(&self, typical_h: f64) -> f64 {
        let line_h = js_math::max(median_of_sorted(&self.heights), typical_h);
        if self.body.len() < 4 || (self.x_max - self.x_min) < 3.0 * line_h {
            return 0.0;
        }
        // Subsample up to 16 evenly spaced strokes so slope stays O(1) even on dense lines.
        let step = (self.body.len() / 16).max(1);
        let sample: Vec<&BoxStroke> = self.body.iter().step_by(step).collect();
        let min_dx = js_math::max(2.0 * line_h, 1.0);
        let mut slopes: Vec<f64> = Vec::new();
        for i in 0..sample.len() {
            for j in (i + 1)..sample.len() {
                let dx = sample[j].x_mid - sample[i].x_mid;
                if dx.abs() < min_dx {
                    continue;
                }
                slopes.push((sample[j].y_max - sample[i].y_max) / dx);
            }
        }
        if slopes.is_empty() {
            return 0.0;
        }
        slopes.sort_by(f64::total_cmp);
        median_of_sorted(&slopes).clamp(-0.25, 0.25)
    }

    /// Orders a line's strokes left-to-right for online handwriting recognisers:
    /// body strokes sort by horizontal midpoint (`x_mid`), and small diacritics
    /// (`i`/`j`-dots, `t`/`f`-crossbars) attach immediately after the body stroke
    /// they sit over, while leading marks (e.g. a `-` bullet left of the first
    /// body stroke) stay in front. This lets delayed edits and crossbacks
    /// recognise cleanly instead of arriving out of order at the end of the line.
    fn ordered_indices(&self) -> Vec<usize> {
        let mut bodies = self.body.clone();
        bodies.sort_by(|a, b| {
            a.x_mid
                .total_cmp(&b.x_mid)
                .then(a.order_pos.cmp(&b.order_pos))
        });
        if self.all.len() == bodies.len() {
            return bodies.iter().map(|s| s.index).collect();
        }
        let body_positions: Vec<usize> = bodies.iter().map(|s| s.order_pos).collect();
        let mut marks: Vec<BoxStroke> = self
            .all
            .iter()
            .copied()
            .filter(|s| !body_positions.contains(&s.order_pos))
            .collect();
        marks.sort_by(|a, b| {
            a.x_mid
                .total_cmp(&b.x_mid)
                .then(a.order_pos.cmp(&b.order_pos))
        });

        let mut before_first: Vec<usize> = Vec::new();
        let mut after_body: Vec<Vec<usize>> = vec![Vec::new(); bodies.len()];
        for m in marks {
            let mut best_overlap: Option<(usize, f64)> = None;
            for (bi, b) in bodies.iter().enumerate() {
                if m.x_mid >= b.x_min && m.x_mid <= b.x_max {
                    // Mark sits horizontally over `b` (e.g. `i`-dot, `t`-bar, `+` bar):
                    // attach to the body stroke whose center is closest (avoiding wide
                    // enclosing boxes/circles).
                    let dist = (m.x_mid - b.x_mid).abs();
                    if best_overlap.is_none_or(|(_, prev)| dist < prev) {
                        best_overlap = Some((bi, dist));
                    }
                }
            }
            if let Some((bi, _)) = best_overlap {
                after_body[bi].push(m.index);
                continue;
            }
            // Standalone mark in open horizontal space (bullet, period, comma, `-`, `=`):
            // keep exact left-to-right `x_mid` order so an operator like `=` or `-` closer
            // to the right word is never teleported past that word.
            let slot = bodies.partition_point(|b| b.x_mid <= m.x_mid);
            if slot == 0 {
                before_first.push(m.index);
            } else {
                after_body[slot - 1].push(m.index);
            }
        }

        let mut out = Vec::with_capacity(self.all.len());
        out.extend(before_first);
        for (bi, b) in bodies.iter().enumerate() {
            out.push(b.index);
            out.extend(&after_body[bi]);
        }
        out
    }

    /// Median vertical midpoint of body strokes (used for reading-order sorting).
    fn sort_y(&self) -> f64 {
        let mut mids: Vec<f64> = self.body.iter().map(|b| b.y_mid).collect();
        mids.sort_by(f64::total_cmp);
        median_of_sorted(&mids)
    }
}

/// Robust estimate of typical letter height across a page, immune to large
/// counts of tiny diacritics (`i`-dots, horizontal `t`-bars, periods).
fn typical_letter_height(items: &[BoxStroke]) -> f64 {
    let mut heights: Vec<f64> = items
        .iter()
        .map(|s| s.height)
        .filter(|&h| h > 0.0)
        .collect();
    if heights.is_empty() {
        return 1.0;
    }
    heights.sort_by(f64::total_cmp);
    let q75 = heights[(heights.len() * 3) / 4];
    let cutoff = 0.35 * q75;
    let body_heights: Vec<f64> = heights.into_iter().filter(|&h| h >= cutoff).collect();
    js_math::max(median_of_sorted(&body_heights), 1.0)
}

/// Maximum horizontal gap (in multiples of `typical_h`) across which two strokes
/// or segments still belong to the same line; wider gaps denote separate columns
/// or margin notes.
const MAX_LINE_X_GAP_RATIO: f64 = 8.0;

/// Best matching line draft for body stroke `s`, if any sits in the same vertical band.
fn match_body_draft(
    drafts: &[Draft],
    s: BoxStroke,
    typical_h: f64,
    band_ratio: f64,
) -> Option<usize> {
    let max_x_gap = js_math::max(MAX_LINE_X_GAP_RATIO * typical_h, 1.0);
    let mut best: Option<(usize, f64)> = None;
    for (i, draft) in drafts.iter().enumerate() {
        let x_gap = if s.x_max < draft.x_min {
            draft.x_min - s.x_max
        } else if s.x_min > draft.x_max {
            s.x_min - draft.x_max
        } else {
            0.0
        };
        if x_gap > max_x_gap {
            continue;
        }
        let (local_mid, local_min, local_max) = draft.local_band(s.x_mid, typical_h);
        let line_h = js_math::max(median_of_sorted(&draft.heights), typical_h * 0.6);
        let dy = (s.y_mid - local_mid).abs();
        let overlap = js_math::max(
            0.0,
            js_math::min(s.y_max, local_max) - js_math::max(s.y_min, local_min),
        );
        let min_h = js_math::max(js_math::min(s.height, line_h), 1.0);
        // Strokes landing horizontally inside an already-written span (e.g. starting
        // the next narrow-ruled line below) need tighter vertical agreement so
        // descenders (g/y/p/q) cannot pull the next line's ascenders (h/t/l/d) up.
        let inside_x = s.x_mid >= draft.x_min && s.x_mid <= draft.x_max;
        let matches = if inside_x {
            let strict_tol =
                js_math::max(js_math::min(band_ratio, 0.58) * line_h, 0.55 * typical_h);
            dy <= strict_tol || (overlap >= 0.50 * min_h && dy <= 0.85 * typical_h)
        } else {
            let tol = js_math::max(js_math::max(band_ratio * line_h, 0.75 * typical_h), 1.0);
            dy <= tol || (overlap >= 0.45 * min_h && dy <= 1.25 * typical_h)
        };
        if matches && best.is_none_or(|(_, prev_dy)| dy < prev_dy) {
            best = Some((i, dy));
        }
    }
    best.map(|(i, _)| i)
}

/// Merges drafts that belong to the same physical line when written out of order
/// (e.g., left and right halves written separately).
fn merge_same_line_drafts(drafts: &mut Vec<Draft>, typical_h: f64) {
    let tol = js_math::max(0.65 * typical_h, 1.0);
    let max_x_gap = js_math::max(MAX_LINE_X_GAP_RATIO * typical_h, 1.0);
    let mut i = 0;
    while i < drafts.len() {
        let mut merged = false;
        let mut j = i + 1;
        while j < drafts.len() {
            let (left_i, right_i) = if drafts[i].x_min <= drafts[j].x_min {
                (i, j)
            } else {
                (j, i)
            };
            let x_gap = js_math::max(0.0, drafts[right_i].x_min - drafts[left_i].x_max);
            let x_overlap = js_math::max(
                0.0,
                js_math::min(drafts[left_i].x_max, drafts[right_i].x_max)
                    - js_math::max(drafts[left_i].x_min, drafts[right_i].x_min),
            );
            let min_w = js_math::max(
                js_math::min(
                    drafts[left_i].x_max - drafts[left_i].x_min,
                    drafts[right_i].x_max - drafts[right_i].x_min,
                ),
                1.0,
            );
            if x_gap <= max_x_gap && x_overlap <= 0.35 * min_w {
                let mid_x = (drafts[left_i].x_max + drafts[right_i].x_min) / 2.0;
                let (y_a, _, _) = drafts[left_i].local_band(mid_x, typical_h);
                let (y_b, _, _) = drafts[right_i].local_band(mid_x, typical_h);
                if (y_a - y_b).abs() <= tol {
                    let other = drafts.remove(j);
                    drafts[i].merge_from(other);
                    merged = true;
                    break;
                }
            }
            j += 1;
        }
        if !merged {
            i += 1;
        }
    }
}

/// Nearest line draft for a small diacritic/punctuation stroke (`i`-dot, `t`-bar,
/// period, bullet), preferring strokes horizontally close to the line.
fn match_mark_draft(drafts: &[Draft], s: BoxStroke, typical_h: f64) -> Option<usize> {
    let mut best: Option<(usize, f64)> = None;
    let x_pad_right = 2.5 * typical_h;
    let x_pad_left = 3.5 * typical_h;
    for (i, draft) in drafts.iter().enumerate() {
        if s.x_max < draft.x_min - x_pad_left || s.x_min > draft.x_max + x_pad_right {
            continue;
        }
        let (local_mid, local_min, local_max) = draft.local_band(s.x_mid, typical_h);
        if s.y_mid < local_min - 0.9 * typical_h || s.y_mid > local_max + 0.6 * typical_h {
            continue;
        }
        let mut min_dx = f64::INFINITY;
        for b in &draft.body {
            let dx = if s.x_max < b.x_min {
                b.x_min - s.x_max
            } else if s.x_min > b.x_max {
                s.x_min - b.x_max
            } else {
                0.0
            };
            if dx < min_dx {
                min_dx = dx;
            }
        }
        let score = min_dx + 2.0 * (s.y_mid - local_mid).abs();
        if best.is_none_or(|(_, prev)| score < prev) {
            best = Some((i, score));
        }
    }
    best.map(|(i, _)| i)
}

fn collect_pen_boxes(strokes: &[SegmentStroke]) -> Vec<BoxStroke> {
    let order: Vec<usize> = (0..strokes.len())
        .filter(|&i| strokes[i].tool == "pen" && strokes[i].points.len() >= 2)
        .collect();
    let order = stable_sort_by_key(order, |&i| start_time(&strokes[i], i));
    order
        .into_iter()
        .enumerate()
        .filter_map(|(order_pos, index)| {
            let (x_min, x_max, y_min, y_max, path_len) = stroke_bounds(&strokes[index].points)?;
            Some(BoxStroke {
                index,
                order_pos,
                x_min,
                x_max,
                y_min,
                y_max,
                x_mid: (x_min + x_max) / 2.0,
                y_mid: (y_min + y_max) / 2.0,
                height: y_max - y_min,
                path_len,
                is_single_point: strokes[index].points.len() < 4,
            })
        })
        .collect()
}

/// Whether a stroke is a standalone straight horizontal section divider rule
/// (very wide, nearly flat, near-straight arc length so cursive words are never matched).
fn is_horizontal_divider(s: BoxStroke, typical_h: f64) -> bool {
    let span_x = s.x_max - s.x_min;
    span_x >= 4.5 * typical_h
        && s.height < 0.18 * typical_h
        && span_x > 12.0 * s.height.max(0.5)
        && s.path_len <= 1.25 * span_x.max(1.0)
}

/// Sorts line drafts top-to-bottom, breaking ties on the same visual row
/// (separate columns / margin notes within half a typical letter height) left-to-right.
fn sort_reading_order(drafts: Vec<Draft>, typical_h: f64) -> Vec<Draft> {
    let mut sorted = stable_sort_by_key(drafts, Draft::sort_y);
    let same_row = js_math::max(0.5 * typical_h, 1.0);
    let mut i = 1;
    while i < sorted.len() {
        let mut j = i;
        while j > 0
            && (sorted[j].sort_y() - sorted[j - 1].sort_y()).abs() <= same_row
            && sorted[j].x_min < sorted[j - 1].x_min
        {
            sorted.swap(j - 1, j);
            j -= 1;
        }
        i += 1;
    }
    sorted
}

/// Groups a page's strokes into lines in reading order (top to bottom).
///
/// Body strokes are clustered spatially with local-x baseline tracking so pauses,
/// delayed edits, and natural handwriting slant keep a line whole. Small strokes
/// (`i`/`j` dots, `t`/`f` crossbars, punctuation, bullets) attach in a second pass
/// so they never shatter a line or steal subsequent strokes.
#[must_use]
pub fn segment_ink_lines(
    strokes: &[SegmentStroke],
    _window_ms: f64,
    band_ratio: f64,
) -> InkSegmentationIndices {
    let mut line_of_stroke = vec![-1; strokes.len()];
    let items = collect_pen_boxes(strokes);
    if items.is_empty() {
        return InkSegmentationIndices {
            lines: Vec::new(),
            line_of_stroke,
        };
    }

    let typical_h = typical_letter_height(&items);
    let mark_cutoff = SMALL_STROKE_RATIO * typical_h;
    let has_body = items
        .iter()
        .any(|s| !s.is_single_point && s.height >= mark_cutoff);
    let mut drafts: Vec<Draft> = Vec::new();
    let mut marks: Vec<BoxStroke> = Vec::new();
    for item in items {
        if item.is_single_point {
            marks.push(item);
        } else if !has_body || item.height >= mark_cutoff {
            if let Some(target) = match_body_draft(&drafts, item, typical_h, band_ratio) {
                drafts[target].push_body(item);
            } else {
                drafts.push(Draft::from_body(item));
            }
        } else {
            marks.push(item);
        }
    }
    merge_same_line_drafts(&mut drafts, typical_h);
    for m in marks {
        if let Some(target) = match_mark_draft(&drafts, m, typical_h) {
            drafts[target].push_mark(m);
        } else if m.is_single_point || (has_body && is_horizontal_divider(m, typical_h)) {
            // Standalone 1-point stray taps and page-wide horizontal divider rules
            // between paragraphs stay unsegmented so they never emit `-` or `(unreadable)`.
            continue;
        } else if let Some(target) = match_body_draft(&drafts, m, typical_h, band_ratio) {
            drafts[target].push_body(m);
        } else {
            drafts.push(Draft::from_body(m));
        }
    }

    let drafts = sort_reading_order(drafts, typical_h);
    let lines = drafts
        .into_iter()
        .enumerate()
        .map(|(line_index, draft)| {
            let stroke_indices: Vec<u32> = draft
                .ordered_indices()
                .into_iter()
                .map(|index| {
                    line_of_stroke[index] = line_index as i32;
                    index as u32
                })
                .collect();
            InkLineIndices {
                stroke_indices,
                y_band: [draft.y_min, draft.y_max],
            }
        })
        .collect();

    InkSegmentationIndices {
        lines,
        line_of_stroke,
    }
}

/// Median of an already-sorted slice; `0` for an empty one.
fn median_of_sorted(sorted: &[f64]) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let middle = sorted.len() >> 1;
    if sorted.len() % 2 == 1 {
        sorted[middle]
    } else {
        (sorted[middle - 1] + sorted[middle]) / 2.0
    }
}

/// Binary insertion keeps `sorted` sorted without re-sorting every stroke.
fn insert_sorted(sorted: &mut Vec<f64>, value: f64) {
    let mut low = 0;
    let mut high = sorted.len();
    while low < high {
        let middle = (low + high) >> 1;
        if sorted[middle] < value {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    sorted.insert(low, value);
}

/// One line as the container stores it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct InkLineRecord {
    /// First stroke of the line in the stored (line-ordered) stroke list.
    pub stroke_start: u32,
    /// Number of strokes in the line.
    pub stroke_count: u32,
    /// Rounded top of the line's band.
    pub y_min: f64,
    /// Rounded bottom of the line's band.
    pub y_max: f64,
    /// The recognised text, `""` when there is none.
    pub text: String,
    /// The engine's confidence, `0` when there is none.
    pub confidence: f64,
}

/// What recognition produced for one line.
#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize)]
pub struct RecognisedLineText {
    /// The recognised text.
    #[serde(default)]
    pub text: Option<String>,
    /// The engine's confidence.
    #[serde(default)]
    pub confidence: Option<f64>,
}

/// The line records for lines stored one after another, given each line's
/// stroke count, band and recognised text (`None` when the line has none).
#[must_use]
pub fn ink_line_records(
    lines: &[(u32, [f64; 2])],
    recognised: &[Option<RecognisedLineText>],
) -> Vec<InkLineRecord> {
    let mut stroke_start = 0u32;
    lines
        .iter()
        .enumerate()
        .map(|(i, &(stroke_count, [y_min, y_max]))| {
            let text = recognised.get(i).and_then(Option::as_ref);
            let record = InkLineRecord {
                stroke_start,
                stroke_count,
                y_min: js_math::round(y_min),
                y_max: js_math::round(y_max),
                text: text.and_then(|t| t.text.clone()).unwrap_or_default(),
                confidence: text.and_then(|t| t.confidence).unwrap_or(0.0),
            };
            stroke_start += stroke_count;
            record
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pen(points: &[f64], t0: f64) -> SegmentStroke {
        SegmentStroke {
            points: points.to_vec(),
            tool: "pen".into(),
            t0: Some(t0),
        }
    }

    #[test]
    fn strokes_on_one_line_written_quickly_group_together() {
        let strokes = [
            pen(&[0.0, 100.0, 10.0, 140.0], 0.0),
            pen(&[20.0, 105.0, 30.0, 138.0], 300.0),
        ];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 1);
        assert_eq!(s.lines[0].stroke_indices, vec![0, 1]);
        assert_eq!(s.lines[0].y_band, [100.0, 140.0]);
        assert_eq!(s.line_of_stroke, vec![0, 0]);
    }

    #[test]
    fn separate_heights_sort_top_down_and_pauses_keep_a_line_whole() {
        let strokes = [
            pen(&[0.0, 500.0, 10.0, 540.0], 0.0),
            pen(&[0.0, 100.0, 10.0, 140.0], 100.0),
            // Same line after a 5 s pause stays on line 0 rather than shattering it.
            pen(&[40.0, 105.0, 50.0, 135.0], 5_000.0),
        ];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 2);
        assert_eq!(s.line_of_stroke, vec![1, 0, 0]);
        assert_eq!(s.lines[0].stroke_indices, vec![1, 2]);
        assert_eq!(s.lines[1].stroke_indices, vec![0]);
    }

    #[test]
    fn diacritics_crossbars_and_delayed_edits_stay_attached_to_their_line() {
        let strokes = [
            // Line 0: stem of 'i', dot of 'i', stem of 't', next letter 's'
            pen(&[100.0, 220.0, 100.0, 260.0], 0.0),
            pen(&[100.0, 202.0, 102.0, 204.0], 100.0),
            pen(&[130.0, 195.0, 130.0, 260.0], 200.0),
            pen(&[160.0, 220.0, 180.0, 260.0], 300.0),
            // Line 1 below
            pen(&[100.0, 340.0, 120.0, 380.0], 500.0),
            // Delayed crossbar on line 0's 't' added after writing line 1
            pen(&[118.0, 215.0, 144.0, 215.0], 900.0),
        ];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 2);
        // Delayed crossbar (5) is placed immediately after its 't' stem (2), before 's' (3).
        assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2, 5, 3]);
        assert_eq!(s.lines[1].stroke_indices, vec![4]);
    }

    #[test]
    fn gentle_slanted_line_stays_intact_across_a_page() {
        // 15 letters sloping down by 4 units each (60 units total > 1 letter height)
        let strokes: Vec<SegmentStroke> = (0..15)
            .map(|i| {
                let x = 100.0 + (i as f64) * 50.0;
                let y = 200.0 + (i as f64) * 4.0;
                pen(&[x, y, x + 25.0, y + 40.0], (i * 150) as f64)
            })
            .collect();
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 1);
        assert_eq!(s.lines[0].stroke_indices.len(), 15);
    }

    #[test]
    fn non_pen_short_and_pointless_strokes_are_not_segmented() {
        let mut highlighter = pen(&[0.0, 1.0, 2.0, 3.0], 0.0);
        highlighter.tool = "highlighter".into();
        let strokes = [highlighter, pen(&[0.0, 1.0], 0.0), pen(&[f64::NAN; 4], 0.0)];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert!(s.lines.is_empty());
        assert_eq!(s.line_of_stroke, vec![-1, -1, -1]);
    }

    #[test]
    fn single_point_taps_attach_to_written_line_and_dividers_stay_unsegmented() {
        let strokes = [
            // Line 0 body + 1-point period tap
            pen(&[100.0, 200.0, 110.0, 250.0], 0.0),
            pen(&[150.0, 200.0, 160.0, 250.0], 100.0),
            pen(&[180.0, 248.0], 200.0),
            // Standalone horizontal divider rule between paragraphs
            pen(&[100.0, 310.0, 800.0, 310.0], 400.0),
            // Line 1 body below divider
            pen(&[100.0, 380.0, 110.0, 430.0], 600.0),
        ];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 2);
        assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2]);
        assert_eq!(s.lines[1].stroke_indices, vec![4]);
        assert_eq!(s.line_of_stroke[3], -1);
    }

    #[test]
    fn narrow_ruled_descenders_and_ascenders_and_far_margin_notes_stay_separate() {
        let strokes = [
            // Line 0: x-height 214..249 plus deep descender 'g' down to 275
            pen(&[120.0, 214.0, 130.0, 249.0], 0.0),
            pen(&[174.0, 214.0, 174.0, 275.0], 100.0),
            pen(&[220.0, 214.0, 230.0, 249.0], 200.0),
            // Line 1 (7mm below): ascender 't' reaching 252.5..319 plus 'h', 'e'
            pen(&[174.0, 252.5, 174.0, 319.0], 500.0),
            pen(&[210.0, 252.5, 210.0, 319.0], 600.0),
            pen(&[250.0, 284.0, 260.0, 319.0], 700.0),
            // Far right margin note on Line 0 (> 8x letter height away)
            pen(&[1400.0, 214.0, 1420.0, 249.0], 900.0),
        ];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 3);
        assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2]);
        assert_eq!(s.lines[1].stroke_indices, vec![6]);
        assert_eq!(s.lines[2].stroke_indices, vec![3, 4, 5]);
    }

    #[test]
    fn records_run_on_from_each_other_and_round_their_band() {
        let recognised = [Some(RecognisedLineText {
            text: Some("hi".into()),
            confidence: Some(0.5),
        })];
        let r = ink_line_records(&[(2, [10.5, 20.4]), (3, [-2.5, 1.0])], &recognised);
        assert_eq!((r[0].stroke_start, r[0].stroke_count), (0, 2));
        assert_eq!((r[0].y_min, r[0].y_max), (11.0, 20.0));
        assert_eq!((r[0].text.as_str(), r[0].confidence), ("hi", 0.5));
        assert_eq!((r[1].stroke_start, r[1].y_min), (2, -2.0));
        assert_eq!((r[1].text.as_str(), r[1].confidence), ("", 0.0));
    }

    #[test]
    fn slanted_unruled_line_and_capitalized_big_heading_stay_intact() {
        // 7-degree uphill slanted sentence across 1500 units with ascender jumps
        let slope = -0.123_f64;
        let mut strokes = Vec::new();
        for i in 0..18 {
            let x = 150.0 + (i as f64) * 75.0;
            let base = 500.0 + (x - 150.0) * slope;
            let top = if i % 5 == 0 { base - 65.0 } else { base - 33.0 };
            strokes.push(pen(&[x, top, x + 20.0, base], (i * 100) as f64));
        }
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 1);
        assert_eq!(s.lines[0].stroke_indices.len(), 18);

        // Capitalized 12mm heading ("Results") over 5mm body: R(tall) + e,s,u(short) + l,t(tall)
        let heading_and_body = [
            pen(&[150.0, 140.0, 180.0, 298.0], 0.0),   // R
            pen(&[230.0, 212.0, 260.0, 298.0], 100.0), // e
            pen(&[310.0, 212.0, 340.0, 298.0], 200.0), // s
            pen(&[390.0, 212.0, 420.0, 298.0], 300.0), // u
            pen(&[470.0, 140.0, 490.0, 298.0], 400.0), // l
            pen(&[550.0, 140.0, 580.0, 298.0], 500.0), // t
            pen(&[630.0, 212.0, 660.0, 298.0], 600.0), // s
            // 5mm body below
            pen(&[150.0, 345.0, 170.0, 378.0], 1000.0),
            pen(&[200.0, 345.0, 220.0, 378.0], 1100.0),
            pen(&[250.0, 345.0, 270.0, 378.0], 1200.0),
        ];
        let hb = segment_ink_lines(&heading_and_body, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(hb.lines.len(), 2);
        assert_eq!(hb.lines[0].stroke_indices, vec![0, 1, 2, 3, 4, 5, 6]);
        assert_eq!(hb.lines[1].stroke_indices, vec![7, 8, 9]);
    }

    #[test]
    fn standalone_inline_operators_stay_in_left_to_right_order() {
        // `y` at x=160..180, `=` bars at x=235..258 (closer to `m` than `y`!), `m` at x=280..320.
        // The `=` bars must remain between `y` and `m`, never teleported after `m`.
        let strokes = [
            pen(&[160.0, 316.0, 180.0, 370.0], 0.0),   // y
            pen(&[235.0, 325.0, 258.0, 325.0], 100.0), // = top
            pen(&[235.0, 340.0, 258.0, 340.0], 200.0), // = bottom
            pen(&[280.0, 316.0, 320.0, 350.0], 300.0), // m
        ];
        let s = segment_ink_lines(&strokes, INK_GROUP_WINDOW_MS, INK_LINE_BAND_RATIO);
        assert_eq!(s.lines.len(), 1);
        assert_eq!(s.lines[0].stroke_indices, vec![0, 1, 2, 3]);
    }
}
