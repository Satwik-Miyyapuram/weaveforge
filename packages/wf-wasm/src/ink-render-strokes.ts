/**
 * Stroke render mapping matching Rust `wf_ink::render_strokes::to_render_strokes`
 * and `wf_ink::ink_svg::palette_css`. Runs in a single pass directly in JS so
 * rendering up to 5,000 strokes per page avoids intermediate object arrays and
 * JS↔WASM serde round-trips.
 */
import type { InkRenderSource, InkRenderStroke } from "./bindings.js";

const FALLBACK_RGB: readonly [number, number, number] = [0.13, 0.14, 0.16];
const hasOwn = Object.prototype.hasOwnProperty;

function channel(value: number): number {
  if (!Number.isFinite(value)) return value === Number.POSITIVE_INFINITY ? 255 : 0;
  return Math.round(Math.min(1, Math.max(0, value)) * 255);
}

function rgbCss(rgb: readonly [number, number, number]): string {
  return `rgb(${channel(rgb[0])}, ${channel(rgb[1])}, ${channel(rgb[2])})`;
}

/**
 * The strokes as the renderer draws them, in source order, with positions in
 * `hidden` left out (matching Rust `to_render_strokes`). Each result carries
 * its source stroke's `points` array, the same one the caller holds, so a path
 * cache keyed on that array still hits, and its `pressures` when the source has
 * them.
 */
export function toRenderStrokes(
  strokes:
    | readonly (InkRenderSource & { readonly points: readonly number[]; readonly pressures?: readonly number[] })[]
    | undefined,
  palette: Readonly<Record<string, readonly [number, number, number]>>,
  hidden?: ReadonlySet<number>,
): (Omit<InkRenderStroke, "at" | "width"> & {
  width: number;
  readonly points: readonly number[];
  readonly pressures?: readonly number[];
})[] {
  if (!strokes || strokes.length === 0) return [];
  const textRgb = hasOwn.call(palette, "text") ? palette.text : undefined;
  const fallback = rgbCss(textRgb ?? FALLBACK_RGB);
  const cssByColour = new Map<string, string>();
  const out: (Omit<InkRenderStroke, "at" | "width"> & {
    width: number;
    readonly points: readonly number[];
    readonly pressures?: readonly number[];
  })[] = [];
  for (let i = 0; i < strokes.length; i += 1) {
    if (hidden !== undefined && hidden.has(i)) continue;
    const stroke = strokes[i]!;
    let colour = cssByColour.get(stroke.colour);
    if (colour === undefined) {
      const rgb = hasOwn.call(palette, stroke.colour) ? palette[stroke.colour] : undefined;
      colour = rgb ? rgbCss(rgb) : fallback;
      cssByColour.set(stroke.colour, colour);
    }
    out.push({
      width: stroke.width,
      colour,
      highlighter: stroke.tool === "highlighter",
      points: stroke.points,
      pressures: stroke.pressures,
    });
  }
  return out;
}
