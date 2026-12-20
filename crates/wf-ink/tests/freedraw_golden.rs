//! The freedraw port against outputs recorded from the former TS modules
//! (`fixtures/freedraw.golden.json`). Long paths are kept as FNV-1a hashes
//! over UTF-16 code units; short ones are also kept whole.

#![allow(clippy::expect_used, clippy::panic, clippy::cast_possible_truncation)]

use serde_json::Value;
use wf_ink::freedraw::{
    DEFAULT_FREEDRAW_SHAPE, FreedrawShape, StrokeOverrides, densify_hermite,
    freedraw_outline_curves, freedraw_path, get_free_draw_svg_path, ink_freedraw_path,
    is_simulated_pressure, js_number, smooth_keeping_corners, turn_degrees,
};

fn golden() -> Value {
    serde_json::from_str(include_str!("fixtures/freedraw.golden.json")).expect("golden parses")
}

fn fnv(text: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for unit in text.encode_utf16() {
        hash ^= u64::from(unit);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn nums(text: &str) -> Vec<f64> {
    text.split(' ')
        .filter(|s| !s.is_empty())
        .map(|s| s.parse().expect("number"))
        .collect()
}

fn joined(values: &[f64]) -> String {
    values
        .iter()
        .map(|&v| js_number(v))
        .collect::<Vec<_>>()
        .join(" ")
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key]
        .as_str()
        .unwrap_or_else(|| panic!("{key} is a string"))
}

fn stroke(g: &Value, name: &str) -> (Vec<f64>, Vec<f64>) {
    let s = &g["strokes"][name];
    (nums(str_of(s, "x")), nums(str_of(s, "y")))
}

fn points(x: &[f64], y: &[f64]) -> Vec<[f64; 2]> {
    x.iter().zip(y).map(|(&a, &b)| [a, b]).collect()
}

fn shape(g: &Value, name: &str) -> FreedrawShape {
    if name == "default" {
        return DEFAULT_FREEDRAW_SHAPE;
    }
    let s = &g["shapes"][name];
    let f = |k: &str| s[k].as_f64().unwrap_or_else(|| panic!("shape {name}.{k}"));
    FreedrawShape {
        thinning: f("thinning"),
        smoothing: f("smoothing"),
        streamline: f("streamline"),
        taper_start: f("taperStart"),
        taper_end: f("taperEnd"),
        pressure_gamma: f("pressureGamma"),
        min_width: f("minWidth"),
        detail: s["detail"].as_f64().unwrap_or(1.0),
    }
}

fn check(case: &Value, got: &str, failures: &mut Vec<String>) {
    let name = str_of(case, "name");
    if let Some(out) = case["out"].as_str()
        && got != out
    {
        failures.push(format!("{name}: out differs\n  want {out}\n  got  {got}"));
        return;
    }
    let len = case["len"].as_u64().expect("len") as usize;
    if got.encode_utf16().count() != len || fnv(got) != str_of(case, "hash") {
        failures.push(format!(
            "{name}: len {} (want {len}), hash {} (want {})",
            got.len(),
            fnv(got),
            str_of(case, "hash")
        ));
    }
}

fn report(failures: &[String], total: usize) {
    assert!(
        failures.is_empty(),
        "{} of {total} differ:\n{}",
        failures.len(),
        failures
            .iter()
            .take(8)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

#[test]
fn freedraw_path_matches_ts() {
    let g = golden();
    // The TS recorded zoomed shapes with page-unit cleanup; zoomed strokes
    // now clean up in screen px (`zoomed_in_writing_keeps_as_many_outline_points`),
    // so only true-size shapes still match it.
    let cases: Vec<&Value> = g["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .filter(|case| shape(&g, str_of(case, "shape")).detail == 1.0)
        .collect();
    let mut failures = Vec::new();
    for case in &cases {
        let (x, y) = stroke(&g, str_of(case, "stroke"));
        let variant = str_of(case, "pressure");
        let pressure = (variant != "none").then(|| {
            nums(str_of(
                &g["strokes"][str_of(case, "stroke")]["pressures"],
                variant,
            ))
        });
        let shape_name = str_of(case, "shape");
        let got = freedraw_path(
            &x,
            &y,
            case["width"].as_f64().expect("width"),
            case["last"].as_bool().expect("last"),
            pressure.as_deref(),
            &shape(&g, shape_name),
        );
        check(case, &got, &mut failures);
    }
    report(&failures, cases.len());
}

/// The numbers of a `freedraw_path` string, without the closing `L` point.
fn path_curves(d: &str) -> Vec<f64> {
    let mut out: Vec<f64> = d
        .split(' ')
        .filter(|t| t.contains(','))
        .flat_map(|t| t.split(',').map(|n| n.parse::<f64>().expect("number")))
        .collect();
    out.truncate(out.len().saturating_sub(2));
    out
}

#[test]
fn freedraw_outline_curves_match_freedraw_path() {
    let g = golden();
    let cases = g["cases"].as_array().expect("cases");
    for case in cases {
        let (x, y) = stroke(&g, str_of(case, "stroke"));
        let variant = str_of(case, "pressure");
        let pressure = (variant != "none").then(|| {
            nums(str_of(
                &g["strokes"][str_of(case, "stroke")]["pressures"],
                variant,
            ))
        });
        let shape = shape(&g, str_of(case, "shape"));
        let width = case["width"].as_f64().expect("width");
        let last = case["last"].as_bool().expect("last");
        let d = freedraw_path(&x, &y, width, last, pressure.as_deref(), &shape);
        let curves = freedraw_outline_curves(&x, &y, width, last, pressure.as_deref(), &shape);
        assert_eq!(curves, path_curves(&d), "{}", str_of(case, "name"));
    }
    assert!(freedraw_outline_curves(&[], &[], 2.0, true, None, &DEFAULT_FREEDRAW_SHAPE).is_empty());
}

#[test]
fn ink_freedraw_path_matches_ts_canvas() {
    let g = golden();
    let cases = g["canvas"].as_array().expect("canvas");
    let mut failures = Vec::new();
    for case in cases {
        let (x, y) = stroke(&g, str_of(case, "stroke"));
        let pressures = nums(str_of(case, "pressures"));
        let got = ink_freedraw_path(
            &points(&x, &y),
            &pressures,
            3.0,
            is_simulated_pressure(&pressures),
            true,
            &DEFAULT_FREEDRAW_SHAPE,
        );
        check(case, &got, &mut failures);
    }
    report(&failures, cases.len());
}

#[test]
fn excalidraw_path_matches_ts() {
    let g = golden();
    let cases = g["excalidraw"].as_array().expect("excalidraw");
    let mut failures = Vec::new();
    for case in cases {
        let (x, y) = stroke(&g, str_of(case, "stroke"));
        let got = get_free_draw_svg_path(
            &points(&x, &y),
            &nums(str_of(case, "pressures")),
            case["strokeWidth"].as_f64().expect("strokeWidth"),
            case["simulatePressure"]
                .as_bool()
                .expect("simulatePressure"),
            case["last"].as_bool().expect("last"),
            &StrokeOverrides::default(),
        );
        check(case, &got, &mut failures);
    }
    report(&failures, cases.len());
}

#[test]
fn densify_and_smoothing_match_ts() {
    let g = golden();
    for piece in g["pieces"].as_array().expect("pieces") {
        let name = str_of(piece, "name");
        let (x, y) = stroke(&g, name);
        let dense = densify_hermite(&points(&x, &y), &nums(str_of(piece, "pressures")));
        let want = &piece["dense"];
        assert_eq!(
            dense.points.len() as u64,
            want["len"].as_u64().expect("len"),
            "{name} len"
        );
        let xs: Vec<f64> = dense.points.iter().map(|p| p[0]).collect();
        let ys: Vec<f64> = dense.points.iter().map(|p| p[1]).collect();
        assert_eq!(fnv(&joined(&xs)), str_of(want, "x"), "{name} dense x");
        assert_eq!(fnv(&joined(&ys)), str_of(want, "y"), "{name} dense y");
        assert_eq!(
            fnv(&joined(&dense.pressures)),
            str_of(want, "pressures"),
            "{name} dense pressures"
        );
        let corners: String = dense
            .corners
            .iter()
            .map(|&c| if c { '1' } else { '0' })
            .collect();
        assert_eq!(corners, str_of(want, "corners"), "{name} corners");
        let smooth = smooth_keeping_corners(&dense.points, &dense.corners, 2.0);
        let sx: Vec<f64> = smooth.iter().map(|p| p[0]).collect();
        let sy: Vec<f64> = smooth.iter().map(|p| p[1]).collect();
        assert_eq!(
            fnv(&joined(&sx)),
            str_of(&piece["smoothDetail2"], "x"),
            "{name} smooth x"
        );
        assert_eq!(
            fnv(&joined(&sy)),
            str_of(&piece["smoothDetail2"], "y"),
            "{name} smooth y"
        );
    }
}

#[test]
fn turn_degrees_matches_ts() {
    let g = golden();
    for line in g["turns"].as_array().expect("turns") {
        let v = nums(line.as_str().expect("turn"));
        let got = turn_degrees([v[0], v[1]], [v[2], v[3]], [v[4], v[5]]);
        assert_eq!(js_number(got), js_number(v[6]), "turn {line}");
    }
}

#[test]
fn simulated_pressure_matches_ts() {
    let g = golden();
    for pair in g["simulated"].as_array().expect("simulated") {
        let pressures = nums(pair[0].as_str().expect("pressures"));
        assert_eq!(
            is_simulated_pressure(&pressures),
            pair[1].as_bool().expect("bool"),
            "{pair}"
        );
    }
}

#[test]
fn js_number_prints_like_js() {
    assert_eq!(js_number(-0.0), "0");
    assert_eq!(js_number(0.1 + 0.2), "0.30000000000000004");
    assert_eq!(js_number(1e21), "1e+21");
    assert_eq!(js_number(1.5e-7), "1.5e-7");
    assert_eq!(js_number(123_456.0), "123456");
    assert_eq!(js_number(f64::NAN), "NaN");
}
