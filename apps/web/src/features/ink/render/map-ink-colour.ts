/**
 * Theme-relative ink colours. A stored stroke hex is canonical: the colour as
 * it looks on the light Paper theme. `mapInkColour(hex, from, to)` carries it
 * between themes in OKLCH, in closed form:
 *
 * - lightness keeps its place between page and text:
 *   t = (L - L_bg,from) / (L_fg,from - L_bg,from), L' = L_bg,to + t (L_fg,to - L_bg,to);
 * - chroma scales with the theme's accents, C' = C k_to / k_from, where
 *   k = mean accent chroma / Paper's mean accent chroma, capped at 1 on a dark
 *   page (Helmholtz-Kohlrausch: saturated colours already look brighter there);
 * - hue is kept; an out-of-gamut result loses chroma along its hue line.
 *
 * Paper maps to itself exactly, and swapping the themes inverts the map, so a
 * colour picked in any theme is stored canonical and round-trips. See
 * docs/building/ink-colours.md for the laws and related work.
 */

import type { InkColour } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";

export interface InkTheme {
  /** Page background, `#rrggbb`. */
  bg: string;
  /** Body text, `#rrggbb`. */
  fg: string;
  /** Accent and status tokens; their mean chroma sets how colourful ink is. */
  accents: readonly string[];
}

/**
 * Every ink slot's value on Paper: the canonical colour space. Theme slots
 * come from themes/light.css; the eight markers are fixed in every theme
 * (styles/editor-workspace.css).
 */
export const PAPER_INK_SLOTS: Readonly<Record<InkColour, string>> = {
  text: "#2b2924",
  accent: "#3b5b8c",
  info: "#2f6f8f",
  good: "#3d7650",
  warn: "#8d6224",
  danger: "#a4443a",
  yellow: "#ffd400",
  red: "#ff6666",
  green: "#5fb236",
  blue: "#2ea8e5",
  purple: "#a28ae5",
  pink: "#e56eee",
  orange: "#f19837",
  grey: "#aaaaaa",
};

export const PAPER_INK_THEME: InkTheme = {
  bg: "#f4f1ea",
  fg: PAPER_INK_SLOTS.text,
  accents: [PAPER_INK_SLOTS.accent, PAPER_INK_SLOTS.info, PAPER_INK_SLOTS.good, PAPER_INK_SLOTS.warn, PAPER_INK_SLOTS.danger],
};

/** `[l, c, h]` in OKLCH (`h` NaN without hue), or empty when `hex` does not parse. */
const oklch = (hex: string) => readyCore().inkHexToOklch(hex);
const lightness = (hex: string) => oklch(hex)[0] ?? 0;
const meanChroma = (theme: InkTheme) =>
  theme.accents.length === 0
    ? 0
    : theme.accents.reduce((sum, a) => sum + (oklch(a)[1] ?? 0), 0) / theme.accents.length;

/** How colourful a theme's ink is relative to Paper's. */
function chromaScale(theme: InkTheme): number {
  const paper = meanChroma(PAPER_INK_THEME);
  const k = paper > 0 && theme.accents.length > 0 ? meanChroma(theme) / paper : 1;
  return lightness(theme.bg) < 0.5 ? Math.min(k, 1) : k;
}

function themeKey(t: InkTheme): string {
  return `${t.bg},${t.fg},${t.accents.join(",")}`;
}

const cache = new Map<string, string>();

export function mapInkColour(hex: string, from: InkTheme, to: InkTheme): string {
  const fromKey = themeKey(from);
  const toKey = themeKey(to);
  const key = `${hex}|${fromKey}|${toKey}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const core = readyCore();
  const [colourL, colourC, colourH] = core.inkHexToOklch(hex);
  if (colourL === undefined) return hex;
  if (fromKey === toKey) {
    const out = core.inkNormalizeHex(hex) ?? hex;
    if (cache.size > 4096) cache.clear();
    cache.set(key, out);
    return out;
  }
  const fromBg = lightness(from.bg);
  const toBg = lightness(to.bg);
  const span = lightness(from.fg) - fromBg;
  const t = span === 0 ? 1 : (colourL - fromBg) / span;
  const l = Math.min(1, Math.max(0, toBg + t * (lightness(to.fg) - toBg)));
  const c = (colourC ?? 0) * (chromaScale(to) / chromaScale(from));
  if (cache.size > 4096) cache.clear();
  // Gamut clamp (chroma along the hue line), then the closest 8-bit hex
  // whose hue stays within 2 degrees: plain rounding can swing the hue near
  // grey or the gamut edge, and its error is amplified on the way back.
  const out = core.inkOklchToHex(l, c, colourH ?? Number.NaN);
  cache.set(key, out);
  return out;
}
