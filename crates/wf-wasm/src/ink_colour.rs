//! OKLab / OKLCH ink colour math for JavaScript, wrapping `wf_core::ink::colour`.
//! An OKLCH colour crosses as `[l, c, h]` with `h` `NaN` when it has no hue.

use wasm_bindgen::prelude::wasm_bindgen;
use wf_core::ink::colour::{
    Oklch, clamp_chroma, hex_distance, hex_to_oklch, normalize_hex, oklch_to_hex,
};

fn oklch(l: f64, c: f64, h: f64) -> Oklch {
    Oklch {
        l,
        c,
        h: (!h.is_nan()).then_some(h),
    }
}

fn packed(colour: Oklch) -> Vec<f64> {
    vec![colour.l, colour.c, colour.h.unwrap_or(f64::NAN)]
}

/// [`hex_to_oklch`] as `[l, c, h]`; empty when `hex` does not parse.
#[must_use]
#[wasm_bindgen(js_name = inkHexToOklch)]
pub fn ink_hex_to_oklch(hex: &str) -> Vec<f64> {
    hex_to_oklch(hex).map_or_else(Vec::new, packed)
}

/// [`normalize_hex`]: `#rrggbb` lower case, or `null` when `hex` does not parse.
#[must_use]
#[wasm_bindgen(js_name = inkNormalizeHex)]
pub fn ink_normalize_hex(hex: &str) -> Option<String> {
    normalize_hex(hex)
}

/// [`clamp_chroma`] into sRGB, as `[l, c, h]`; pass `NaN` for no hue.
#[must_use]
#[wasm_bindgen(js_name = inkClampChroma)]
pub fn ink_clamp_chroma(l: f64, c: f64, h: f64) -> Vec<f64> {
    packed(clamp_chroma(oklch(l, c, h)))
}

/// [`oklch_to_hex`]: gamut-clamped, then the closest hue-keeping 8-bit hex.
#[must_use]
#[wasm_bindgen(js_name = inkOklchToHex)]
pub fn ink_oklch_to_hex(l: f64, c: f64, h: f64) -> String {
    oklch_to_hex(oklch(l, c, h))
}

/// [`hex_distance`]: OKLab Euclidean distance; `NaN` when either hex does not parse.
#[must_use]
#[wasm_bindgen(js_name = inkOklabDistance)]
pub fn ink_oklab_distance(a: &str, b: &str) -> f64 {
    hex_distance(a, b).unwrap_or(f64::NAN)
}
