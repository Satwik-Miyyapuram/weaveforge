//! Behaviour of the corner-keeping smoothing and Hermite densify, moved
//! from the former TS tests (`excalidraw-freedraw.test.ts`).

#![allow(
    clippy::expect_used,
    clippy::panic,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::float_cmp
)]

use std::f64::consts::PI;

use wf_ink::freedraw::{
    DEFAULT_FREEDRAW_SHAPE, StrokeOverrides, densify_hermite, get_free_draw_svg_path,
    ink_freedraw_path, smooth_keeping_corners,
};

/// The numbers in an SVG path, read like `/-?\d+(?:\.\d+)?/g`.
fn path_numbers(d: &str) -> Vec<f64> {
    let b = d.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let start = i;
        if b[i] == b'-' && i + 1 < b.len() && b[i + 1].is_ascii_digit() {
            i += 1;
        }
        if !b[i].is_ascii_digit() {
            i = start + 1;
            continue;
        }
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i + 1 < b.len() && b[i] == b'.' && b[i + 1].is_ascii_digit() {
            i += 1;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
        }
        out.push(d[start..i].parse().expect("number"));
    }
    out
}

/// The JS tests' Park-Miller generator, in doubles as JS ran it.
struct Lcg(f64);

impl Lcg {
    fn next(&mut self) -> f64 {
        self.0 = (self.0 * 16807.0) % 2_147_483_647.0;
        self.0 / 2_147_483_647.0
    }
}

/// A "V" whose corner sits at y = 100, sampled every 5 units.
fn v_shape() -> Vec<[f64; 2]> {
    let mut v: Vec<[f64; 2]> = (0..21)
        .map(|i| [f64::from(i) * 2.5, f64::from(i) * 5.0])
        .collect();
    v.extend((0..20).map(|i| [52.5 + f64::from(i) * 2.5, 95.0 - f64::from(i) * 5.0]));
    v
}

/// A circle of radius 40 about (50, 50), `n` samples, each nudged by up to `noise`.
fn shaky_circle(n: usize, noise: f64) -> Vec<[f64; 2]> {
    let mut seed = Lcg(7.0);
    (0..=n)
        .map(|i| {
            let a = (i as f64 / n as f64) * 2.0 * PI;
            let x = 50.0 + 40.0 * a.cos() + (seed.next() - 0.5) * 2.0 * noise;
            let y = 50.0 + 40.0 * a.sin() + (seed.next() - 0.5) * 2.0 * noise;
            [x, y]
        })
        .collect()
}

/// How much the outer edge's distance from (50, 50) wanders: 0 for a true circle.
fn wobble(d: &str) -> f64 {
    let nums = path_numbers(d);
    let radii: Vec<f64> = nums
        .as_chunks::<2>()
        .0
        .iter()
        .map(|[x, y]| (x - 50.0).hypot(y - 50.0))
        .filter(|&r| r > 40.0)
        .collect();
    let mean = radii.iter().sum::<f64>() / radii.len() as f64;
    (radii.iter().map(|r| (r - mean).powi(2)).sum::<f64>() / radii.len() as f64).sqrt()
}

fn distance_to_path(pts: &[[f64; 2]], x: f64, y: f64) -> f64 {
    pts.windows(2).fold(f64::INFINITY, |best, w| {
        let [ax, ay] = w[0];
        let [bx, by] = w[1];
        let (dx, dy) = (bx - ax, by - ay);
        let len2 = dx * dx + dy * dy;
        let u = if len2 > 0.0 {
            (((x - ax) * dx + (y - ay) * dy) / len2).clamp(0.0, 1.0)
        } else {
            0.0
        };
        best.min((ax + u * dx - x).hypot(ay + u * dy - y))
    })
}

/// One screen pixel at 100% zoom, in the stroke's 0.1 mm units (96 dpi).
const SCREEN_PX: f64 = 254.0 / 96.0;

#[test]
fn smoothing_keeps_a_corner_and_both_ends() {
    let v = v_shape();
    let out = smooth_keeping_corners(&v, &[], 1.0);
    assert_eq!(out.len(), v.len());
    assert_eq!(out[0], v[0]);
    assert_eq!(out[20], v[20]);
    assert_eq!(out.last(), v.last());
    let two = [[0.0, 0.0], [1.0, 1.0]];
    assert_eq!(smooth_keeping_corners(&two, &[], 1.0), two.to_vec());
}

#[test]
fn shaky_circle_wobbles_less_than_old_raw_points() {
    let old = StrokeOverrides {
        thinning: Some(0.0),
        smoothing: Some(0.5),
        streamline: Some(0.5),
        size: Some(2.0 * 1.35),
        tapers: None,
        detail: None,
    };
    for noise in [0.5, 1.0] {
        let pts = shaky_circle(120, noise);
        let press = vec![0.5; pts.len()];
        let now = wobble(&ink_freedraw_path(
            &pts,
            &press,
            2.0,
            true,
            true,
            &DEFAULT_FREEDRAW_SHAPE,
        ));
        let before = wobble(&get_free_draw_svg_path(&pts, &press, 0.0, true, true, &old));
        assert!(
            now < before,
            "noise {noise}: wobble {now} vs {before} before"
        );
    }
}

#[test]
fn dense_shake_is_smoothed_not_pinned() {
    for n in [400, 1200] {
        for noise in [0.2, 0.5] {
            let pts = shaky_circle(n, noise);
            let out = smooth_keeping_corners(&pts, &[], 1.0);
            let pinned = (1..out.len() - 1).filter(|&i| out[i] == pts[i]).count();
            assert_eq!(
                pinned, 0,
                "{n} samples, noise {noise}: {pinned} points pinned"
            );
            let w = wobble(&ink_freedraw_path(
                &pts,
                &vec![0.5; pts.len()],
                2.0,
                false,
                true,
                &DEFAULT_FREEDRAW_SHAPE,
            ));
            assert!(w < 0.3, "{n} samples, noise {noise}: wobble {w}");
        }
    }
}

#[test]
fn zig_zag_keeps_vertices_within_half_a_pixel() {
    // The same hand gesture at 100% and 300% zoom: 24 px legs, 120 degree
    // turns, a sample every `step` screen px with a 0.15 px shake.
    let vertices: Vec<[f64; 2]> = (0..7)
        .map(|k| {
            [
                f64::from(k) * 24.0 * (PI / 6.0).cos(),
                if k % 2 == 1 { 12.0 } else { -12.0 },
            ]
        })
        .collect();
    for zoom in [1.0, 3.0] {
        for step in [0.5, 1.0, 2.0, 4.0] {
            let unit = SCREEN_PX / zoom;
            let mut seed = Lcg(7.0);
            let mut pts = Vec::new();
            for w in vertices.windows(2) {
                let [ax, ay] = w[0];
                let [bx, by] = w[1];
                let n = ((bx - ax).hypot(by - ay) / step).round() as usize;
                for j in 0..n {
                    let u = j as f64 / n as f64;
                    let x = (ax + (bx - ax) * u + (seed.next() - 0.5) * 0.3) * unit;
                    let y = (ay + (by - ay) * u + (seed.next() - 0.5) * 0.3) * unit;
                    pts.push([x, y]);
                }
            }
            let last = vertices[vertices.len() - 1];
            pts.push([last[0] * unit, last[1] * unit]);
            let dense = densify_hermite(&pts, &vec![0.5; pts.len()]);
            let out = smooth_keeping_corners(&dense.points, &dense.corners, 1.0);
            for &[vx, vy] in &vertices[1..vertices.len() - 1] {
                let off = distance_to_path(&out, vx * unit, vy * unit) / unit;
                assert!(
                    off < 0.5,
                    "zoom {zoom}, a sample every {step} px: a vertex is {off:.2} px off"
                );
            }
        }
    }
}

/// How far a 4 mm loop, written slowly, shrinks after smoothing at `detail`.
fn small_loop_shrink(detail: f64) -> f64 {
    let r = 20.0;
    let n = ((2.0 * PI * r) / 0.5).round() as usize * 2;
    let pts: Vec<[f64; 2]> = (0..=n)
        .map(|i| {
            let a = (i as f64 / n as f64) * 4.0 * PI;
            [r * a.sin(), r * a.cos()]
        })
        .collect();
    let out = smooth_keeping_corners(&pts, &[], detail);
    let inner = &out[n / 4..(3 * n) / 4];
    r - inner.iter().map(|p| p[0].hypot(p[1])).sum::<f64>() / inner.len() as f64
}

#[test]
fn zoomed_in_a_tiny_loop_keeps_its_size() {
    let flat = small_loop_shrink(1.0);
    let zoomed = small_loop_shrink(4.0);
    assert!(flat > 0.0 && flat < 0.5, "true size shrink {flat}");
    assert!(
        zoomed < flat / 4.0,
        "zoomed shrink {zoomed} vs true size {flat}"
    );
}

/// The same cursive "eee" gesture, sampled every screen px with a 0.15 px
/// shake and a real pen's varying pressure, at `zoom` (page units = px / zoom).
fn cursive_at(zoom: f64) -> (Vec<[f64; 2]>, Vec<f64>) {
    let unit = SCREEN_PX / zoom;
    let mut seed = Lcg(11.0);
    let n = 360;
    let mut pts = Vec::new();
    let mut pressures = Vec::new();
    for i in 0..=n {
        let a = f64::from(i) / f64::from(n) * 6.0 * PI;
        let x = 3.0 * a + 8.0 * a.sin() + (seed.next() - 0.5) * 0.3;
        let y = -12.0 * (1.0 - a.cos()) + (seed.next() - 0.5) * 0.3;
        pts.push([x * unit, y * unit]);
        pressures.push(0.5 + 0.2 * (a * 0.7).sin());
    }
    (pts, pressures)
}

/// The outline of the gesture at `zoom`, drawn with that zoom's detail,
/// in screen px about the first sample.
fn cursive_outline(zoom: f64) -> Vec<[f64; 2]> {
    let (pts, pressures) = cursive_at(zoom);
    let shape = wf_ink::freedraw::FreedrawShape {
        detail: zoom,
        ..DEFAULT_FREEDRAW_SHAPE
    };
    let d = ink_freedraw_path(&pts, &pressures, 3.0, false, true, &shape);
    let unit = SCREEN_PX / zoom;
    path_numbers(&d)
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[x, y]| [(x - pts[0][0]) / unit, (y - pts[0][1]) / unit])
        .collect()
}

#[test]
fn zoomed_in_writing_keeps_as_many_outline_points() {
    // Written the same on screen, a word keeps its detail at every zoom: the
    // cleanup and outline spacing are screen distances, not page distances.
    let flat = cursive_outline(1.0).len() as f64;
    for zoom in [2.0, 4.0, 8.0] {
        let zoomed = cursive_outline(zoom).len() as f64;
        assert!(
            zoomed > flat * 0.85,
            "zoom {zoom}: {zoomed} outline numbers vs {flat} at true size"
        );
    }
}
