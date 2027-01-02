//! Freehand stroke outlines as SVG path data: the shape every ink stroke is
//! drawn with on paper, notes and the canvas.
//!
//! Four parts, in the order a stroke goes through them:
//! - clean-up of the raw pen samples (twin samples, near points, pressure
//!   smoothing), then pressure reshaping by the stroke shape;
//! - Hermite densifying, which fills long gaps with curve points and keeps
//!   real corners;
//! - corner-keeping smoothing, which evens out jitter but leaves corners
//!   sharp;
//! - the perfect-freehand outline and Excalidraw's SVG path writer.
//!
//! Output matches the former TS modules byte for byte: sin, cos, acos and pow
//! come from fdlibm (`libm`), as V8's do, and `hypot`, `min` and `max` follow
//! V8 (`js_math`).
//!
//! The outline is ported from perfect-freehand v1.2.0 (MIT License,
//! Copyright (c) 2021 Steve Ruiz).
//!
//! `get_free_draw_svg_path`, `med`, `TO_FIXED_PRECISION` and
//! `getSvgPathFromStroke` are ported from Excalidraw v0.18.1 (commit
//! a2ec2889babf7d2295469c6d90ebe77fae57df84,
//! packages/excalidraw/renderer/renderElement.ts), MIT License,
//! Copyright (c) 2020 Excalidraw.

use crate::js_math;
use std::f64::consts::{PI, SQRT_2};

/// Turn, in degrees, above which a bend counts as a corner.
pub const CORNER_DEGREES: f64 = 50.0;
const CORNER_SPAN: f64 = 10.0;
const SMOOTHING_SPAN: f64 = 10.0;

const HERMITE_MIN_SPAN: f64 = 3.0;
const HERMITE_STEP: f64 = 1.0;
const HERMITE_MAX_PIECES: f64 = 32.0;

const TWIN_SPAN: f64 = 1.01;
const TWIN_NEXT: f64 = 3.0;
const TWIN_MIN: usize = 4;
const MERGE_SPAN: f64 = 2.0;
const PRESSURE_SPAN: f64 = 20.0;

/// Drawn width per stroke width.
pub const WIDTH_RATIO: f64 = 1.35;
/// Thinning for mouse strokes, which carry no real pressure.
pub const MOUSE_THINNING: f64 = 0.0;

const RATE_OF_PRESSURE_CHANGE: f64 = 0.275;
const FIXED_PI: f64 = PI + 0.0001;

/// How a stroke's outline is shaped. `detail` is the zoom detail (1 at true
/// size), which shrinks the merge and smoothing spans.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FreedrawShape {
    /// How much pressure thins the stroke (0 = even width).
    pub thinning: f64,
    /// How much the outline edges are softened.
    pub smoothing: f64,
    /// How much the pen path is evened out.
    pub streamline: f64,
    /// Taper length at the start, in px (0 = none).
    pub taper_start: f64,
    /// Taper length at the end, in px (0 = none).
    pub taper_end: f64,
    /// Pressure is raised to this power (1 = unchanged).
    pub pressure_gamma: f64,
    /// Lowest pressure counted before the gamma.
    pub min_width: f64,
    /// Zoom detail, 1 at true size.
    pub detail: f64,
}

/// The pen shape: thinning 0.6, smoothing 0.5, streamline 0.15, no tapers.
pub const DEFAULT_FREEDRAW_SHAPE: FreedrawShape = FreedrawShape {
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.15,
    taper_start: 0.0,
    taper_end: 0.0,
    pressure_gamma: 1.0,
    min_width: 0.0,
    detail: 1.0,
};

impl Default for FreedrawShape {
    fn default() -> Self {
        DEFAULT_FREEDRAW_SHAPE
    }
}

/// Options that replace Excalidraw's defaults in `get_free_draw_svg_path`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct StrokeOverrides {
    /// Thinning in place of 0.6.
    pub thinning: Option<f64>,
    /// Smoothing in place of 0.5.
    pub smoothing: Option<f64>,
    /// Streamline in place of 0.5.
    pub streamline: Option<f64>,
    /// Size in place of `stroke_width * 4.25`.
    pub size: Option<f64>,
    /// Start and end taper lengths.
    pub tapers: Option<(f64, f64)>,
    /// Zoom detail in place of 1: the outline's spacing and end trims are
    /// divided by it, so they hold in screen px.
    pub detail: Option<f64>,
}

/// `Math.sign`: keeps ±0 and NaN.
fn js_sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x
    }
}

fn step_between(a: [f64; 2], b: [f64; 2]) -> f64 {
    js_math::hypot(b[0] - a[0], b[1] - a[1])
}

/// Cumulative length along the points.
fn along(points: &[[f64; 2]]) -> Vec<f64> {
    let mut along = Vec::with_capacity(points.len());
    along.push(0.0);
    for i in 1..points.len() {
        along.push(along[i - 1] + step_between(points[i - 1], points[i]));
    }
    along
}

// ---- corner smoothing ----

/// The turn at `q` from `p` to `r`, in degrees; 0 when either leg is empty.
#[must_use]
pub fn turn_degrees(p: [f64; 2], q: [f64; 2], r: [f64; 2]) -> f64 {
    let ax = q[0] - p[0];
    let ay = q[1] - p[1];
    let bx = r[0] - q[0];
    let by = r[1] - q[1];
    let lengths = js_math::hypot(ax, ay) * js_math::hypot(bx, by);
    if !(lengths > 0.0) {
        return 0.0;
    }
    (libm::acos(js_math::max(
        -1.0,
        js_math::min(1.0, (ax * bx + ay * by) / lengths),
    )) * 180.0)
        / PI
}

fn corner_mask(points: &[[f64; 2]], corner_span: f64) -> Vec<bool> {
    let n = points.len();
    let mut mask = vec![false; n];
    let apart = |a: [f64; 2], b: [f64; 2]| js_math::hypot(a[0] - b[0], a[1] - b[1]);
    for i in 1..n.saturating_sub(1) {
        let q = points[i];
        let mut back = i - 1;
        while back > 0 && apart(points[back], q) < corner_span {
            back -= 1;
        }
        let mut ahead = i + 1;
        while ahead < n - 1 && apart(points[ahead], q) < corner_span {
            ahead += 1;
        }
        // Keep `CORNER_SPAN` on `back` to preserve bit-exact golden parity with the TS reference (`freedraw_golden`).
        if apart(points[back], q) < CORNER_SPAN || apart(points[ahead], q) < corner_span {
            continue;
        }
        if turn_degrees(points[back], q, points[ahead]) > CORNER_DEGREES {
            mask[i] = true;
        }
    }
    mask
}

/// Evens out jitter with a distance-weighted average, but never moves a
/// corner or a `pinned` point, and never averages across one.
#[must_use]
pub fn smooth_keeping_corners(points: &[[f64; 2]], pinned: &[bool], detail: f64) -> Vec<[f64; 2]> {
    let n = points.len();
    if n < 3 {
        return points.to_vec();
    }
    let span = SMOOTHING_SPAN / detail;
    let mut fixed = corner_mask(points, CORNER_SPAN / detail);
    for (i, &pin) in pinned.iter().enumerate().take(n) {
        if pin {
            fixed[i] = true;
        }
    }
    let along = along(points);
    let mut out = points.to_vec();
    for i in 1..n - 1 {
        if fixed[i] {
            continue;
        }
        let [mut sx, mut sy] = points[i];
        let mut sw = 1.0;
        for step in [-1isize, 1] {
            let mut j = i as isize + step;
            while j >= 0 && (j as usize) < n {
                let ju = j as usize;
                let w = 1.0 - (along[ju] - along[i]).abs() / span;
                if w <= 0.0 {
                    break;
                }
                sx += w * points[ju][0];
                sy += w * points[ju][1];
                sw += w;
                if fixed[ju] {
                    break;
                }
                j += step;
            }
        }
        out[i] = [sx / sw, sy / sw];
    }
    out
}

// ---- Hermite densifying ----

/// Points, pressures and corner flags after densifying.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Densified {
    /// The input points with curve points between.
    pub points: Vec<[f64; 2]>,
    /// One pressure per point.
    pub pressures: Vec<f64>,
    /// True at the input points that are corners.
    pub corners: Vec<bool>,
}

fn tangent_at(points: &[[f64; 2]], i: usize, out_side: bool, corner: bool) -> [f64; 2] {
    let [x, y] = points[i];
    let prev = if i > 0 { Some(points[i - 1]) } else { None };
    let next = points.get(i + 1).copied();
    let (px, py) = prev.map_or((0.0, 0.0), |p| (x - p[0], y - p[1]));
    let (nx, ny) = next.map_or((0.0, 0.0), |p| (p[0] - x, p[1] - y));
    let pl = js_math::hypot(px, py);
    let nl = js_math::hypot(nx, ny);
    if !(pl > 0.0) && !(nl > 0.0) {
        return [0.0, 0.0];
    }
    if !(pl > 0.0) {
        return [nx, ny];
    }
    if !(nl > 0.0) {
        return [px, py];
    }
    if corner {
        return if out_side { [nx, ny] } else { [px, py] };
    }
    let sx = px + nx;
    let sy = py + ny;
    let sl = js_math::hypot(sx, sy);
    if !(sl > 0.0) {
        return [0.0, 0.0];
    }
    let magnitude = if out_side { nl } else { pl };
    [(sx / sl) * magnitude, (sy / sl) * magnitude]
}

fn turn_side(p: [f64; 2], q: [f64; 2], r: [f64; 2]) -> f64 {
    js_sign((q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]))
}

fn stored_corners(points: &[[f64; 2]], min_span: f64) -> Vec<bool> {
    let n = points.len();
    let interior = |i: usize| i > 0 && i + 1 < n;
    let turns: Vec<f64> = (0..n)
        .map(|i| {
            if interior(i) {
                turn_degrees(points[i - 1], points[i], points[i + 1])
            } else {
                0.0
            }
        })
        .collect();
    let sides: Vec<f64> = (0..n)
        .map(|i| {
            if interior(i) {
                turn_side(points[i - 1], points[i], points[i + 1])
            } else {
                0.0
            }
        })
        .collect();
    let span = |i: isize| -> f64 {
        if i >= 0 && (i as usize) + 1 < n {
            step_between(points[i as usize], points[i as usize + 1])
        } else {
            0.0
        }
    };
    let mut spans: Vec<f64> = (0..n.saturating_sub(1)).map(|i| span(i as isize)).collect();
    spans.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = spans.get(spans.len() >> 1).copied().unwrap_or(0.0);
    let filled = if median < min_span {
        js_math::max(min_span, 3.0 * median)
    } else {
        min_span
    };
    // A neighbour's turn, ignored when it bends the other way over a real
    // span (an S-bend, not a rounded corner).
    let rival = |i: usize, j: isize| -> f64 {
        if j < 0 || j as usize >= n {
            return 0.0;
        }
        let t = turns[j as usize];
        if t > CORNER_DEGREES
            && sides[j as usize] == -sides[i]
            && span((i as isize).min(j)) > min_span
        {
            0.0
        } else {
            t
        }
    };
    turns
        .iter()
        .enumerate()
        .map(|(i, &t)| {
            let ii = i as isize;
            t > CORNER_DEGREES
                && t >= 2.0 * js_math::max(rival(i, ii - 1), rival(i, ii + 1))
                && js_math::max(span(ii - 1), span(ii)) > filled
        })
        .collect()
}

/// Fills every gap longer than 3 px with cubic Hermite points about 1 px
/// apart (at most 32 pieces), with pressure interpolated linearly. Corners
/// keep one-sided tangents so they stay sharp; `corners` flags them.
#[must_use]
pub fn densify_hermite(points: &[[f64; 2]], pressures: &[f64]) -> Densified {
    densify_hermite_at(points, pressures, 1.0)
}

/// `densify_hermite` at zoom `detail`: the 3 px and 1 px are screen px.
#[must_use]
pub fn densify_hermite_at(points: &[[f64; 2]], pressures: &[f64], detail: f64) -> Densified {
    let min_span = HERMITE_MIN_SPAN / detail;
    let mut out = Densified::default();
    let corner = stored_corners(points, min_span);
    for i in 0..points.len() {
        out.points.push(points[i]);
        out.pressures
            .push(pressures.get(i).copied().unwrap_or(f64::NAN));
        out.corners.push(corner[i]);
        if i + 1 >= points.len() {
            break;
        }
        let [ax, ay] = points[i];
        let [bx, by] = points[i + 1];
        let length = js_math::hypot(bx - ax, by - ay);
        if !(length > min_span) {
            continue;
        }
        let pieces = js_math::min(
            HERMITE_MAX_PIECES,
            (length / (HERMITE_STEP / detail)).ceil(),
        );
        let m1 = tangent_at(points, i, true, corner[i]);
        let m2 = tangent_at(points, i + 1, false, corner[i + 1]);
        let pa = pressures.get(i).copied().unwrap_or(f64::NAN);
        let pb = pressures.get(i + 1).copied().unwrap_or(f64::NAN);
        let mut k = 1.0;
        while k < pieces {
            let u = k / pieces;
            let uu = u * u;
            let uuu = uu * u;
            let h00 = 2.0 * uuu - 3.0 * uu + 1.0;
            let h10 = uuu - 2.0 * uu + u;
            let h01 = -2.0 * uuu + 3.0 * uu;
            let h11 = uuu - uu;
            out.points.push([
                h00 * ax + h10 * m1[0] + h01 * bx + h11 * m2[0],
                h00 * ay + h10 * m1[1] + h01 * by + h11 * m2[1],
            ]);
            out.pressures.push(pa + (pb - pa) * u);
            out.corners.push(false);
            k += 1.0;
        }
    }
    out
}

// ---- perfect-freehand ----

#[derive(Debug, Clone, Copy)]
struct StrokePoint {
    point: [f64; 2],
    pressure: f64,
    vector: [f64; 2],
    distance: f64,
    running_length: f64,
}

#[derive(Debug, Clone, Copy)]
struct StrokeOptions {
    size: f64,
    thinning: f64,
    smoothing: f64,
    streamline: f64,
    simulate_pressure: bool,
    last: bool,
    taper_start: f64,
    taper_end: f64,
    detail: f64,
}

fn add(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] + b[0], a[1] + b[1]]
}

fn sub(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}

fn mul(a: [f64; 2], n: f64) -> [f64; 2] {
    [a[0] * n, a[1] * n]
}

fn per(a: [f64; 2]) -> [f64; 2] {
    [a[1], -a[0]]
}

fn dpr(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn uni(a: [f64; 2]) -> [f64; 2] {
    let len = js_math::hypot(a[0], a[1]);
    [a[0] / len, a[1] / len]
}

fn dist2(a: [f64; 2], b: [f64; 2]) -> f64 {
    let d = sub(a, b);
    d[0] * d[0] + d[1] * d[1]
}

fn lrp(a: [f64; 2], b: [f64; 2], t: f64) -> [f64; 2] {
    add(a, mul(sub(b, a), t))
}

fn rot_around(a: [f64; 2], c: [f64; 2], r: f64) -> [f64; 2] {
    let s = libm::sin(r);
    let co = libm::cos(r);
    let px = a[0] - c[0];
    let py = a[1] - c[1];
    let nx = px * co - py * s;
    let ny = px * s + py * co;
    [nx + c[0], ny + c[1]]
}

fn xy(p: [f64; 3]) -> [f64; 2] {
    [p[0], p[1]]
}

/// Excalidraw's easeOutSine.
fn easing(t: f64) -> f64 {
    libm::sin((t * PI) / 2.0)
}

fn stroke_radius(size: f64, thinning: f64, pressure: f64) -> f64 {
    size * easing(0.5 - thinning * (0.5 - pressure))
}

/// `getStrokePoints`. A missing pressure is NaN.
fn stroke_points(input: &[[f64; 3]], options: &StrokeOptions) -> Vec<StrokePoint> {
    if input.is_empty() {
        return Vec::new();
    }
    let t = 0.15 + (1.0 - options.streamline) * 0.85;
    let mut pts = input.to_vec();
    if pts.len() == 2 {
        let last = pts[1];
        pts.truncate(1);
        for i in 1..5 {
            let p = lrp(xy(pts[0]), xy(last), f64::from(i) / 4.0);
            pts.push([p[0], p[1], f64::NAN]);
        }
    }
    if pts.len() == 1 {
        let p = pts[0];
        pts.push([p[0] + 1.0, p[1] + 1.0, p[2]]);
    }
    let first_pressure = if pts[0][2] >= 0.0 { pts[0][2] } else { 0.25 };
    let mut points = vec![StrokePoint {
        point: xy(pts[0]),
        pressure: first_pressure,
        vector: [1.0, 1.0],
        distance: 0.0,
        running_length: 0.0,
    }];
    let mut reached = false;
    let mut running_length = 0.0;
    let mut prev = points[0];
    let max = pts.len() - 1;
    for (i, &p) in pts.iter().enumerate().skip(1) {
        let point = if options.last && i == max {
            xy(p)
        } else {
            lrp(prev.point, xy(p), t)
        };
        if prev.point[0] == point[0] && prev.point[1] == point[1] {
            continue;
        }
        let distance = js_math::hypot(point[1] - prev.point[1], point[0] - prev.point[0]);
        running_length += distance;
        if i < max && !reached {
            if running_length < options.size / options.detail {
                continue;
            }
            reached = true;
        }
        prev = StrokePoint {
            point,
            pressure: if p[2] >= 0.0 { p[2] } else { 0.5 },
            vector: uni(sub(prev.point, point)),
            distance,
            running_length,
        };
        points.push(prev);
    }
    points[0].vector = points.get(1).map_or([0.0, 0.0], |p| p.vector);
    points
}

/// `getStrokeOutlinePoints` with round caps (perfect-freehand's defaults).
#[allow(clippy::too_many_lines)]
fn stroke_outline(points: &[StrokePoint], options: &StrokeOptions) -> Vec<[f64; 2]> {
    let StrokeOptions {
        size,
        smoothing,
        thinning,
        simulate_pressure,
        last: is_complete,
        taper_start,
        taper_end,
        detail,
        ..
    } = *options;
    let start_ease = |t: f64| t * (2.0 - t);
    let end_ease = |t: f64| {
        let t = t - 1.0;
        t * t * t + 1.0
    };
    if points.is_empty() || size <= 0.0 {
        return Vec::new();
    }
    let n = points.len();
    let total_length = points[n - 1].running_length;
    let min_distance = libm::pow(size * smoothing / detail, 2.0);
    let mut left: Vec<[f64; 2]> = Vec::new();
    let mut right: Vec<[f64; 2]> = Vec::new();

    let mut prev_pressure = points
        .iter()
        .take(10)
        .fold(points[0].pressure, |acc, curr| {
            let mut pressure = curr.pressure;
            if simulate_pressure {
                let sp = js_math::min(1.0, curr.distance / size);
                let rp = js_math::min(1.0, 1.0 - sp);
                pressure = js_math::min(1.0, acc + (rp - acc) * (sp * RATE_OF_PRESSURE_CHANGE));
            }
            (acc + pressure) / 2.0
        });

    let thinning_on = thinning != 0.0 && !thinning.is_nan();
    let mut radius = stroke_radius(size, thinning, points[n - 1].pressure);
    let mut first_radius: Option<f64> = None;
    let mut prev_vector = points[0].vector;
    let mut pl = points[0].point;
    let mut pr = pl;
    let mut tl;
    let mut tr;
    let mut is_prev_sharp = false;

    for i in 0..n {
        let StrokePoint {
            point,
            vector,
            distance,
            running_length,
            pressure: p,
        } = points[i];
        let mut pressure = p;
        if i < n - 1 && total_length - running_length < 3.0 / detail {
            continue;
        }
        if thinning_on {
            if simulate_pressure {
                let sp = js_math::min(1.0, distance / size);
                let rp = js_math::min(1.0, 1.0 - sp);
                pressure = js_math::min(
                    1.0,
                    prev_pressure + (rp - prev_pressure) * (sp * RATE_OF_PRESSURE_CHANGE),
                );
            }
            radius = stroke_radius(size, thinning, pressure);
        } else {
            radius = size / 2.0;
        }
        if first_radius.is_none() {
            first_radius = Some(radius);
        }
        let ts = if running_length < taper_start {
            start_ease(running_length / taper_start)
        } else {
            1.0
        };
        let te = if total_length - running_length < taper_end {
            end_ease((total_length - running_length) / taper_end)
        } else {
            1.0
        };
        radius = js_math::max(0.01, radius * js_math::min(ts, te));

        let next_vector = if i < n - 1 {
            points[i + 1].vector
        } else {
            vector
        };
        let next_dpr = if i < n - 1 {
            dpr(vector, next_vector)
        } else {
            1.0
        };
        let prev_dpr = dpr(vector, prev_vector);
        let is_sharp = prev_dpr < 0.0 && !is_prev_sharp;
        let is_next_sharp = next_dpr < 0.0;

        if is_sharp || is_next_sharp {
            let offset = mul(per(prev_vector), radius);
            let step = 1.0 / 13.0;
            let mut t = 0.0;
            tl = pl;
            tr = pr;
            while t <= 1.0 {
                tl = rot_around(sub(point, offset), point, FIXED_PI * t);
                left.push(tl);
                tr = rot_around(add(point, offset), point, FIXED_PI * -t);
                right.push(tr);
                t += step;
            }
            pl = tl;
            pr = tr;
            if is_next_sharp {
                is_prev_sharp = true;
            }
            continue;
        }
        is_prev_sharp = false;

        if i == n - 1 {
            let offset = mul(per(vector), radius);
            left.push(sub(point, offset));
            right.push(add(point, offset));
            continue;
        }

        let offset = mul(per(lrp(next_vector, vector, next_dpr)), radius);
        tl = sub(point, offset);
        if i <= 1 || dist2(pl, tl) > min_distance {
            left.push(tl);
            pl = tl;
        }
        tr = add(point, offset);
        if i <= 1 || dist2(pr, tr) > min_distance {
            right.push(tr);
            pr = tr;
        }
        prev_pressure = pressure;
        prev_vector = vector;
    }

    let first_point = points[0].point;
    let last_point = if n > 1 {
        points[n - 1].point
    } else {
        add(points[0].point, [1.0, 1.0])
    };
    let mut start_cap: Vec<[f64; 2]> = Vec::new();
    let mut end_cap: Vec<[f64; 2]> = Vec::new();
    let tapered = |x: f64| x != 0.0 && !x.is_nan();

    if n == 1 {
        if !(tapered(taper_start) || tapered(taper_end)) || is_complete {
            let fr = match first_radius {
                Some(r) if tapered(r) => r,
                _ => radius,
            };
            let start = add(
                first_point,
                mul(uni(per(sub(first_point, last_point))), -fr),
            );
            let mut dots = Vec::new();
            let step = 1.0 / 13.0;
            let mut t = step;
            while t <= 1.0 {
                dots.push(rot_around(start, first_point, FIXED_PI * 2.0 * t));
                t += step;
            }
            return dots;
        }
    } else {
        if !tapered(taper_start) {
            let step = 1.0 / 13.0;
            let mut t = step;
            while t <= 1.0 {
                start_cap.push(rot_around(right[0], first_point, FIXED_PI * t));
                t += step;
            }
        }
        let lv = points[n - 1].vector;
        let direction = per([-lv[0], -lv[1]]);
        if tapered(taper_end) {
            end_cap.push(last_point);
        } else {
            let start = add(last_point, mul(direction, radius));
            let step = 1.0 / 29.0;
            let mut t = step;
            while t < 1.0 {
                end_cap.push(rot_around(start, last_point, FIXED_PI * 3.0 * t));
                t += step;
            }
        }
    }
    right.reverse();
    left.extend(end_cap);
    left.extend(right);
    left.extend(start_cap);
    left
}

// ---- SVG path text ----

/// `String(x)` for a JS number.
#[must_use]
pub fn js_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".to_owned();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    let x = x + 0.0;
    let a = x.abs();
    if x != 0.0 && (a < 1e-6 || a >= 1e21) {
        let s = format!("{x:e}");
        return match s.find('e') {
            Some(e) if !s[e + 1..].starts_with('-') => format!("{}e+{}", &s[..e], &s[e + 1..]),
            _ => s,
        };
    }
    format!("{x}")
}

/// Fixed-size stack buffer for zero-allocation number formatting.
struct StackBuf {
    buf: [u8; 64],
    len: usize,
}

impl StackBuf {
    fn new() -> Self {
        Self {
            buf: [0; 64],
            len: 0,
        }
    }

    fn as_str(&self) -> &str {
        std::str::from_utf8(&self.buf[..self.len]).unwrap_or_default()
    }
}

impl std::fmt::Write for StackBuf {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        let bytes = s.as_bytes();
        let end = self.len.saturating_add(bytes.len());
        if end > self.buf.len() {
            return Err(std::fmt::Error);
        }
        self.buf[self.len..end].copy_from_slice(bytes);
        self.len = end;
        Ok(())
    }
}

/// Formats `x` identically to [`js_number`] into a stack buffer with no heap allocation.
fn format_js_number_stack(x: f64) -> StackBuf {
    use std::fmt::Write as _;

    let mut buf = StackBuf::new();
    if x.is_nan() {
        let _ = buf.write_str("NaN");
        return buf;
    }
    if x.is_infinite() {
        let _ = buf.write_str(if x > 0.0 { "Infinity" } else { "-Infinity" });
        return buf;
    }
    let x = x + 0.0;
    let a = x.abs();
    if x != 0.0 && (a < 1e-6 || a >= 1e21) {
        let mut raw = StackBuf::new();
        let _ = write!(raw, "{x:e}");
        let s = raw.as_str();
        if let Some(e) = s.find('e')
            && !s[e + 1..].starts_with('-')
        {
            let _ = buf.write_str(&s[..e]);
            let _ = buf.write_str("e+");
            let _ = buf.write_str(&s[e + 1..]);
            return buf;
        }
        return raw;
    }
    let _ = write!(buf, "{x}");
    buf
}

/// Excalidraw's `TO_FIXED_PRECISION` replace: keeps at most two digits after
/// each decimal point and drops the rest of that number (digits, `e`, `-`).
fn write_fixed_precision(s: &str, out: &mut impl std::fmt::Write) {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        let _ = out.write_char(c as char);
        i += 1;
        if c != b'.' {
            continue;
        }
        let mut kept = 0;
        while kept < 2 && i < bytes.len() && bytes[i].is_ascii_digit() {
            let _ = out.write_char(bytes[i] as char);
            i += 1;
            kept += 1;
        }
        while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'e' || bytes[i] == b'-')
        {
            i += 1;
        }
    }
}

fn svg_path_from_stroke(points: &[[f64; 2]]) -> String {
    if points.is_empty() {
        return String::new();
    }
    let push_pt = |out: &mut String, p: [f64; 2]| {
        write_fixed_precision(format_js_number_stack(p[0]).as_str(), out);
        out.push(',');
        write_fixed_precision(format_js_number_stack(p[1]).as_str(), out);
    };
    let med = |a: [f64; 2], b: [f64; 2]| [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
    let max = points.len() - 1;
    let mut out = String::with_capacity(points.len() * 32);
    out.push_str("M ");
    push_pt(&mut out, points[0]);
    out.push_str(" Q ");
    for (i, &p) in points.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        push_pt(&mut out, p);
        out.push(' ');
        if i == max {
            push_pt(&mut out, med(p, points[0]));
            out.push_str(" L ");
            push_pt(&mut out, points[0]);
            out.push_str(" Z");
        } else {
            push_pt(&mut out, med(p, points[i + 1]));
        }
    }
    out
}

/// A number as it reads back from [`svg_path_from_stroke`]'s text: `String(x)`
/// cut to two decimals, so the curves trace the same geometry as the path.
fn path_number(x: f64) -> f64 {
    let raw = format_js_number_stack(x);
    let mut fixed = StackBuf::new();
    write_fixed_precision(raw.as_str(), &mut fixed);
    fixed.as_str().parse().unwrap_or(f64::NAN)
}

/// [`svg_path_from_stroke`] as numbers: the start, then a control and an end
/// point per quadratic curve. Empty for no points.
fn curves_from_stroke(points: &[[f64; 2]]) -> Vec<f64> {
    let Some(&first) = points.first() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(2 + points.len() * 4);
    out.extend([path_number(first[0]), path_number(first[1])]);
    for (i, &p) in points.iter().enumerate() {
        let next = points.get(i + 1).copied().unwrap_or(first);
        out.extend([
            path_number(p[0]),
            path_number(p[1]),
            path_number(f64::midpoint(p[0], next[0])),
            path_number(f64::midpoint(p[1], next[1])),
        ]);
    }
    out
}

/// Excalidraw's `getFreeDrawSvgPath`: the outline of `points` as SVG path
/// data, with size `stroke_width * 4.25`, thinning 0.6, smoothing 0.5,
/// streamline 0.5 and easeOutSine, unless `overrides` replace them.
/// A missing pressure falls back to perfect-freehand's default.
#[must_use]
pub fn get_free_draw_svg_path(
    points: &[[f64; 2]],
    pressures: &[f64],
    stroke_width: f64,
    simulate_pressure: bool,
    last: bool,
    overrides: &StrokeOverrides,
) -> String {
    svg_path_from_stroke(&free_draw_outline(
        points,
        pressures,
        stroke_width,
        simulate_pressure,
        last,
        overrides,
    ))
}

/// The outline points behind [`get_free_draw_svg_path`].
fn free_draw_outline(
    points: &[[f64; 2]],
    pressures: &[f64],
    stroke_width: f64,
    simulate_pressure: bool,
    last: bool,
    overrides: &StrokeOverrides,
) -> Vec<[f64; 2]> {
    let input: Vec<[f64; 3]> = if simulate_pressure {
        points.iter().map(|p| [p[0], p[1], f64::NAN]).collect()
    } else if points.is_empty() {
        vec![[0.0, 0.0, 0.5]]
    } else {
        points
            .iter()
            .enumerate()
            .map(|(i, p)| [p[0], p[1], pressures.get(i).copied().unwrap_or(f64::NAN)])
            .collect()
    };
    let (taper_start, taper_end) = overrides.tapers.unwrap_or((0.0, 0.0));
    let options = StrokeOptions {
        size: overrides.size.unwrap_or(stroke_width * 4.25),
        thinning: overrides.thinning.unwrap_or(0.6),
        smoothing: overrides.smoothing.unwrap_or(0.5),
        streamline: overrides.streamline.unwrap_or(0.5),
        simulate_pressure,
        last,
        taper_start,
        taper_end,
        detail: overrides.detail.unwrap_or(1.0),
    };
    stroke_outline(&stroke_points(&input, &options), &options)
}

// ---- ink strokes ----

/// Drops the second sample of each pen "twin" (a sample right on top of the
/// one before it, then a real step), when twins are common in the stroke.
fn drop_twins(points: &[[f64; 2]], pressures: &[f64], detail: f64) -> (Vec<[f64; 2]>, Vec<f64>) {
    let n = points.len();
    if n < 3 {
        return (points.to_vec(), pressures.to_vec());
    }
    let is_twin = |i: usize| {
        step_between(points[i - 1], points[i]) < TWIN_SPAN / detail
            && step_between(points[i], points[i + 1]) >= TWIN_NEXT / detail
    };
    let twins = (1..n - 1).filter(|&i| is_twin(i)).count();
    if twins < TWIN_MIN || twins * 6 < n - 1 {
        return (points.to_vec(), pressures.to_vec());
    }
    let pressure = |i: usize| pressures.get(i).copied().unwrap_or(f64::NAN);
    let mut kept = vec![points[0]];
    let mut kept_pressures = vec![pressure(0)];
    for (i, &point) in points.iter().enumerate().skip(1) {
        if i < n - 1 && is_twin(i) {
            continue;
        }
        kept.push(point);
        kept_pressures.push(pressure(i));
    }
    (kept, kept_pressures)
}

/// Averages runs of points closer than `span` into one, except at corners;
/// the first and last points stay exact.
fn merge_close(points: &[[f64; 2]], pressures: &[f64], span: f64) -> (Vec<[f64; 2]>, Vec<f64>) {
    let n = points.len();
    let apart = |a: [f64; 2], b: [f64; 2]| js_math::hypot(a[0] - b[0], a[1] - b[1]) >= span;
    let pressure = |i: usize| pressures.get(i).copied().unwrap_or(f64::NAN);
    let mut merged = Vec::new();
    let mut kept = Vec::new();
    let mut i = 0;
    while i < n {
        let first = points[i];
        let mut j = i + 1;
        while j < n && !apart(points[j], first) {
            j += 1;
        }
        let lone = j - i > 1
            && (i == 0 || apart(points[i - 1], first))
            && (j == n || apart(points[j - 1], points[j]));
        let corner = lone
            && i > 0
            && j < n
            && turn_degrees(points[i - 1], first, points[j]) > CORNER_DEGREES;
        if !lone || corner {
            merged.push(first);
            kept.push(pressure(i));
            i += 1;
            continue;
        }
        let (mut sx, mut sy) = (0.0, 0.0);
        for p in &points[i..j] {
            sx += p[0];
            sy += p[1];
        }
        let count = (j - i) as f64;
        merged.push([sx / count, sy / count]);
        kept.push(pressure(j - 1));
        i = j;
    }
    if let Some(end) = merged.len().checked_sub(1) {
        merged[0] = points[0];
        merged[end] = points[n - 1];
    }
    (merged, kept)
}

/// Pressure averaged over `span` of stroke each way, weighted by distance.
fn smooth_pressures(points: &[[f64; 2]], pressures: &[f64], span: f64) -> Vec<f64> {
    let along = along(points);
    let n = points.len();
    (0..pressures.len())
        .map(|i| {
            let mut sum = 0.0;
            let mut weights = 0.0;
            let mut j = i as isize;
            while j >= 0 && along[i] - along[j as usize] < span {
                let w = 1.0 - (along[i] - along[j as usize]) / span;
                sum += w * pressures[j as usize];
                weights += w;
                j -= 1;
            }
            let mut j = i + 1;
            while j < n && along[j] - along[i] < span {
                let w = 1.0 - (along[j] - along[i]) / span;
                sum += w * pressures[j];
                weights += w;
                j += 1;
            }
            sum / weights
        })
        .collect()
}

/// True when every pressure is within 1/255 of 0.5: a mouse or a pen that
/// reports no pressure.
#[must_use]
pub fn is_simulated_pressure(pressures: &[f64]) -> bool {
    !pressures.iter().any(|p| (p - 0.5).abs() > 1.0 / 255.0)
}

/// The SVG path of an ink stroke: twin and near samples cleaned up, pressure
/// reshaped by `shape` and smoothed, gaps densified, jitter smoothed with
/// corners kept, then outlined. Every cleanup distance is divided by
/// `shape.detail`, so a stroke keeps its detail in screen px at any zoom.
#[must_use]
pub fn ink_freedraw_path(
    points: &[[f64; 2]],
    pressures: &[f64],
    width: f64,
    simulate_pressure: bool,
    last: bool,
    shape: &FreedrawShape,
) -> String {
    svg_path_from_stroke(&ink_outline(
        points,
        pressures,
        width,
        simulate_pressure,
        last,
        shape,
    ))
}

/// The outline points behind [`ink_freedraw_path`].
fn ink_outline(
    points: &[[f64; 2]],
    pressures: &[f64],
    width: f64,
    simulate_pressure: bool,
    last: bool,
    shape: &FreedrawShape,
) -> Vec<[f64; 2]> {
    let drawn = js_math::max(0.0, width) * WIDTH_RATIO;
    let overrides = StrokeOverrides {
        thinning: Some(if simulate_pressure {
            MOUSE_THINNING
        } else {
            shape.thinning
        }),
        smoothing: Some(shape.smoothing),
        streamline: Some(shape.streamline),
        size: Some(if simulate_pressure {
            drawn
        } else {
            drawn / SQRT_2
        }),
        tapers: (shape.taper_start > 0.0 || shape.taper_end > 0.0)
            .then_some((shape.taper_start, shape.taper_end)),
        detail: Some(shape.detail),
    };
    let reshaped: Vec<f64> =
        if simulate_pressure || (shape.pressure_gamma == 1.0 && shape.min_width == 0.0) {
            pressures.to_vec()
        } else {
            pressures
                .iter()
                .map(|&p| libm::pow(js_math::max(shape.min_width, p), shape.pressure_gamma))
                .collect()
        };
    let (twins, twin_pressures) = drop_twins(points, &reshaped, shape.detail);
    let (kept, mut kept_pressures) =
        merge_close(&twins, &twin_pressures, MERGE_SPAN / shape.detail);
    if !simulate_pressure {
        kept_pressures = smooth_pressures(&kept, &kept_pressures, PRESSURE_SPAN / shape.detail);
    }
    let dense = densify_hermite_at(&kept, &kept_pressures, shape.detail);
    free_draw_outline(
        &smooth_keeping_corners(&dense.points, &dense.corners, shape.detail),
        &dense.pressures,
        0.0,
        simulate_pressure,
        last,
        &overrides,
    )
}

/// `ink_freedraw_path` for a stored stroke: `pressure` holds bytes (0-255)
/// and counts only when it has one per point; otherwise the stroke is drawn
/// as a mouse stroke.
#[must_use]
pub fn freedraw_path(
    x: &[f64],
    y: &[f64],
    width: f64,
    last: bool,
    pressure: Option<&[f64]>,
    shape: &FreedrawShape,
) -> String {
    svg_path_from_stroke(&stored_outline(x, y, width, last, pressure, shape))
}

/// [`freedraw_path`] as numbers, with no SVG text built: `[startX, startY,
/// cp1x, cp1y, end1x, end1y, ...]`, one control and end point per quadratic
/// curve, cut to two decimals like the path. Empty for no points.
#[must_use]
pub fn freedraw_outline_curves(
    x: &[f64],
    y: &[f64],
    width: f64,
    last: bool,
    pressure: Option<&[f64]>,
    shape: &FreedrawShape,
) -> Vec<f64> {
    if x.is_empty() || y.is_empty() {
        return Vec::new();
    }
    curves_from_stroke(&stored_outline(x, y, width, last, pressure, shape))
}

/// The outline points behind [`freedraw_path`].
fn stored_outline(
    x: &[f64],
    y: &[f64],
    width: f64,
    last: bool,
    pressure: Option<&[f64]>,
    shape: &FreedrawShape,
) -> Vec<[f64; 2]> {
    let count = x.len().min(y.len());
    let real = pressure.filter(|p| p.len() == count);
    let points: Vec<[f64; 2]> = (0..count).map(|i| [x[i], y[i]]).collect();
    let pressures: Vec<f64> = (0..count)
        .map(|i| real.map_or(0.5, |p| p[i] / 255.0))
        .collect();
    ink_outline(
        &points,
        &pressures,
        width,
        is_simulated_pressure(&pressures),
        last,
        shape,
    )
}
