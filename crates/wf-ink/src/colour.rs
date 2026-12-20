//! OKLab / OKLCH colour math for theme-relative ink, a port of the `culori`
//! calls the web map used (`oklch`, `clampChroma(..., "oklch")`,
//! `differenceEuclidean("oklab")`, `parseHex`, `formatHex`). Same matrices
//! (Ottosson's, at culori's precision), same sRGB transfer and the same
//! fdlibm `cbrt`/`pow`/`atan2`/`sin`/`cos` V8 uses, so results match the JS.

use std::f64::consts::PI;

/// sRGB channels in 0..1 (may stray outside before a gamut check).
pub type Rgb = [f64; 3];
/// An OKLab colour: `[l, a, b]`.
pub type Oklab = [f64; 3];

/// An OKLCH colour. `h` is `None` for an achromatic colour (`c == 0`), as in culori.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Oklch {
    /// Lightness, 0..1.
    pub l: f64,
    /// Chroma, 0 up.
    pub c: f64,
    /// Hue in degrees, 0..360, or `None` when there is no hue.
    pub h: Option<f64>,
}

/// culori's OKLCH chroma range is 0..0.4; `clampChroma` searches to 1/2^13 of it.
const CHROMA_RESOLUTION: f64 = 0.4 / 8192.0;

/// `parseHex`: `#rgb` or `#rrggbb` (the `#` optional) as channels in 0..1. An
/// alpha digit (`#rgba`, `#rrggbbaa`) parses but is dropped, as `formatHex` drops it.
#[must_use]
pub fn parse_hex(hex: &str) -> Option<Rgb> {
    let digits = hex.strip_prefix('#').unwrap_or(hex);
    if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let [r, g, b] = match digits.len() {
        6 | 8 => {
            let value = u32::from_str_radix(digits.get(..6)?, 16).ok()?;
            [value >> 16, (value >> 8) & 0xff, value & 0xff]
        }
        3 | 4 => {
            let value = u32::from_str_radix(digits.get(..3)?, 16).ok()?;
            [
                (value >> 8) * 17,
                ((value >> 4) & 0xf) * 17,
                (value & 0xf) * 17,
            ]
        }
        _ => return None,
    };
    Some([
        f64::from(r) / 255.0,
        f64::from(g) / 255.0,
        f64::from(b) / 255.0,
    ])
}

/// `formatHex`: each channel clamped to 0..1, scaled and rounded as `Math.round`.
#[must_use]
pub fn format_hex(rgb: Rgb) -> String {
    let byte = |v: f64| crate::js_math::round(v.clamp(0.0, 1.0) * 255.0) as u8;
    format!(
        "#{:02x}{:02x}{:02x}",
        byte(rgb[0]),
        byte(rgb[1]),
        byte(rgb[2])
    )
}

/// A hex as `#rrggbb` lower case, or `None` if it does not parse.
#[must_use]
pub fn normalize_hex(hex: &str) -> Option<String> {
    parse_hex(hex).map(format_hex)
}

fn sign_or_one(c: f64) -> f64 {
    if c < 0.0 { -1.0 } else { 1.0 }
}

fn to_linear(c: f64) -> f64 {
    let abs = c.abs();
    if abs <= 0.04045 {
        c / 12.92
    } else {
        sign_or_one(c) * libm::pow((abs + 0.055) / 1.055, 2.4)
    }
}

fn to_gamma(c: f64) -> f64 {
    let abs = c.abs();
    if abs > 0.003_130_8 {
        sign_or_one(c) * (1.055 * libm::pow(abs, 1.0 / 2.4) - 0.055)
    } else {
        c * 12.92
    }
}

/// sRGB to OKLab.
#[must_use]
pub fn rgb_to_oklab(rgb: Rgb) -> Oklab {
    let [r, g, b] = rgb.map(to_linear);
    let l = libm::cbrt(
        0.412_221_469_470_763 * r + 0.536_332_537_261_734_8 * g + 0.051_445_993_267_502_2 * b,
    );
    let m = libm::cbrt(
        0.211_903_495_817_825_2 * r + 0.680_699_550_645_234_4 * g + 0.107_396_953_536_940_6 * b,
    );
    let s = libm::cbrt(
        0.088_302_459_190_056_4 * r + 0.281_718_839_136_121_5 * g + 0.629_978_701_673_822_2 * b,
    );
    [
        0.210_454_268_309_314 * l + 0.793_617_774_702_305_4 * m - 0.004_072_043_011_619_3 * s,
        1.977_998_532_431_168_4 * l - 2.428_592_242_048_58 * m + 0.450_593_709_617_411 * s,
        0.025_904_042_465_547_8 * l + 0.782_771_712_457_529_6 * m - 0.808_675_754_923_077_4 * s,
    ]
}

/// OKLab to sRGB, unclamped.
#[must_use]
pub fn oklab_to_rgb(lab: Oklab) -> Rgb {
    let [l, a, b] = lab;
    let lc = libm::pow(
        l + 0.396_337_777_376_174_9 * a + 0.215_803_757_309_913_6 * b,
        3.0,
    );
    let mc = libm::pow(
        l - 0.105_561_345_815_658_6 * a - 0.063_854_172_825_813_3 * b,
        3.0,
    );
    let sc = libm::pow(
        l - 0.089_484_177_529_811_9 * a - 1.291_485_548_019_409_2 * b,
        3.0,
    );
    [
        4.076_741_636_075_957 * lc - 3.307_711_539_258_061_6 * mc + 0.230_969_903_182_104_4 * sc,
        -1.268_437_973_285_031_7 * lc + 2.609_757_349_287_688_7 * mc - 0.341_319_376_002_657_3 * sc,
        -0.004_196_076_138_675_6 * lc - 0.703_418_617_935_936_2 * mc + 1.707_614_694_074_611_7 * sc,
    ]
    .map(to_gamma)
}

/// OKLab to OKLCH; the hue is `None` when the chroma is exactly 0.
#[must_use]
pub fn oklab_to_oklch(lab: Oklab) -> Oklch {
    let [l, a, b] = lab;
    let c = (a * a + b * b).sqrt();
    let h = (c != 0.0).then(|| {
        let h = (libm::atan2(b, a) * 180.0 / PI) % 360.0;
        if h < 0.0 { h + 360.0 } else { h }
    });
    Oklch { l, c, h }
}

/// OKLCH to OKLab; a missing hue reads as 0.
#[must_use]
pub fn oklch_to_oklab(colour: Oklch) -> Oklab {
    let Oklch { l, c, h } = colour;
    if c == 0.0 {
        return [l, 0.0, 0.0];
    }
    let h = h.unwrap_or(0.0) / 180.0 * PI;
    [l, c * libm::cos(h), c * libm::sin(h)]
}

/// `oklch(hex)`: the hex as OKLCH, or `None` if it does not parse.
#[must_use]
pub fn hex_to_oklch(hex: &str) -> Option<Oklch> {
    parse_hex(hex).map(|rgb| oklab_to_oklch(rgb_to_oklab(rgb)))
}

/// Euclidean distance in OKLab (`differenceEuclidean("oklab")`).
#[must_use]
pub fn oklab_distance(a: Oklab, b: Oklab) -> f64 {
    let (dl, da, db) = (a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    (dl * dl + da * da + db * db).sqrt()
}

/// [`oklab_distance`] between two hexes; `None` if either does not parse.
#[must_use]
pub fn hex_distance(a: &str, b: &str) -> Option<f64> {
    Some(oklab_distance(
        rgb_to_oklab(parse_hex(a)?),
        rgb_to_oklab(parse_hex(b)?),
    ))
}

fn displayable(colour: Oklch) -> bool {
    oklab_to_rgb(oklch_to_oklab(colour))
        .iter()
        .all(|v| (0.0..=1.0).contains(v))
}

/// `clampChroma(colour, "oklch")`: an out-of-sRGB colour loses chroma along its
/// hue line (binary search to culori's resolution); a grey still out of gamut
/// has its RGB channels clipped.
#[must_use]
pub fn clamp_chroma(colour: Oklch) -> Oklch {
    if displayable(colour) {
        return colour;
    }
    let mut clamped = Oklch { c: 0.0, ..colour };
    if !displayable(clamped) {
        let rgb = oklab_to_rgb(oklch_to_oklab(clamped)).map(|v| v.clamp(0.0, 1.0));
        return oklab_to_oklch(rgb_to_oklab(rgb));
    }
    let (mut start, mut end, mut last_good) = (0.0, colour.c, 0.0);
    while end - start > CHROMA_RESOLUTION {
        clamped.c = start + (end - start) * 0.5;
        if displayable(clamped) {
            last_good = clamped.c;
            start = clamped.c;
        } else {
            end = clamped.c;
        }
    }
    if displayable(clamped) {
        clamped
    } else {
        Oklch {
            c: last_good,
            ..clamped
        }
    }
}

fn hue_gap(a: f64, b: f64) -> f64 {
    ((((a - b) % 360.0) + 540.0) % 360.0 - 180.0).abs()
}

/// Rounds to 8-bit sRGB: of the hexes within 2 steps per channel of the
/// nearest, the one closest to `target` in OKLab whose hue stays within 2
/// degrees of the target's (a grey, chroma <= 0.02, always keeps it).
#[must_use]
pub fn nearest_hex(target: Oklch) -> String {
    let lab = oklch_to_oklab(target);
    let nearest = oklab_to_rgb(lab).map(|v| crate::js_math::round(v.clamp(0.0, 1.0) * 255.0));
    let keeps_hue = |rgb: Rgb| {
        let c = oklab_to_oklch(rgb_to_oklab(rgb));
        target
            .h
            .is_none_or(|h| c.c <= 0.02 || hue_gap(c.h.unwrap_or(0.0), h) <= 2.0)
    };
    let score = |rgb: Rgb| oklab_distance(rgb_to_oklab(rgb), lab);
    let unit = |v: [f64; 3]| v.map(|c| c / 255.0);
    let mut best = unit(nearest);
    let mut best_score = if keeps_hue(best) {
        score(best)
    } else {
        f64::INFINITY
    };
    for dr in -2..=2 {
        for dg in -2..=2 {
            for db in -2..=2 {
                let bytes = [
                    nearest[0] + f64::from(dr),
                    nearest[1] + f64::from(dg),
                    nearest[2] + f64::from(db),
                ];
                if bytes.iter().any(|v| !(0.0..=255.0).contains(v)) {
                    continue;
                }
                let rgb = unit(bytes);
                let s = score(rgb);
                if s < best_score && keeps_hue(rgb) {
                    best = rgb;
                    best_score = s;
                }
            }
        }
    }
    format_hex(best)
}

/// An OKLCH colour as the closest 8-bit hex: [`clamp_chroma`], then [`nearest_hex`].
#[must_use]
pub fn oklch_to_hex(colour: Oklch) -> String {
    nearest_hex(clamp_chroma(colour))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64, eps: f64) -> bool {
        (a - b).abs() <= eps
    }

    #[test]
    fn parses_and_formats_hex() {
        assert_eq!(normalize_hex("#FFF").as_deref(), Some("#ffffff"));
        assert_eq!(normalize_hex("3b5B8c").as_deref(), Some("#3b5b8c"));
        assert_eq!(normalize_hex("#3b5b8c80").as_deref(), Some("#3b5b8c"));
        assert_eq!(parse_hex("#12345"), None);
        assert_eq!(parse_hex("#ggg"), None);
        assert_eq!(parse_hex("+12"), None);
        assert_eq!(format_hex([1.2, -0.1, 0.5]), "#ff0080");
    }

    #[test]
    fn hex_round_trips_through_oklch() {
        for r in (0..=255).step_by(15) {
            for g in (0..=255).step_by(17) {
                for b in (0..=255).step_by(51) {
                    let hex = format!("#{r:02x}{g:02x}{b:02x}");
                    let c = hex_to_oklch(&hex).unwrap();
                    assert_eq!(format_hex(oklab_to_rgb(oklch_to_oklab(c))), hex);
                    // Pure corner hexes like #000033 drift slightly below 0 on round-trip;
                    // culori's own clampChroma shifts them to #00032d too.
                    if displayable(c) {
                        assert_eq!(
                            oklch_to_hex(c),
                            hex,
                            "nearest hex of an exact displayable hex is itself"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn matches_culori_values() {
        let red = hex_to_oklch("#ff0000").unwrap();
        assert!(close(red.l, 0.627_955_4, 1e-6), "{red:?}");
        assert!(close(red.c, 0.257_683_3, 1e-6), "{red:?}");
        assert!(close(red.h.unwrap(), 29.233_885, 1e-4), "{red:?}");
        assert_eq!(hex_to_oklch("#000000").unwrap().h, None);
    }

    #[test]
    fn clamps_chroma_into_srgb_along_the_hue() {
        let wild = Oklch {
            l: 0.7,
            c: 0.4,
            h: Some(150.0),
        };
        let clamped = clamp_chroma(wild);
        assert!(displayable(clamped));
        assert!(clamped.c < wild.c && clamped.c > 0.1);
        assert!(!displayable(Oklch {
            c: clamped.c + 2.0 * CHROMA_RESOLUTION,
            ..clamped
        }));
        assert_eq!(clamped.h, wild.h);
        let inside = hex_to_oklch("#3b5b8c").unwrap();
        assert_eq!(clamp_chroma(inside), inside);
    }

    #[test]
    fn distance_is_euclidean_in_oklab() {
        assert!(close(
            hex_distance("#000000", "#ffffff").unwrap(),
            1.0,
            1e-6
        ));
        assert_eq!(hex_distance("#3b5b8c", "#3b5b8c"), Some(0.0));
        assert_eq!(hex_distance("#3b5b8c", "nope"), None);
        let d = hex_distance("#2b2924", "#2c2a25").unwrap();
        assert!(d > 0.0 && d < 0.02);
    }
}
