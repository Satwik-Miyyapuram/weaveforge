"use client";

/**
 * Ink drawn to a 2D canvas, for the page export. The screen draws ink as SVG
 * (`InkPageInk`): a canvas there is its own GPU layer.
 */

import type { InkStroke } from "@weaveforge/core";
import type { InkPalette } from "../render/parts-1";
import { HIGHLIGHTER_ALPHA } from "../render/canvas-renderer";
import { freedrawShapeKey, type FreedrawShape } from "../render/freedraw-shape";
import { readyCore } from "@/lib/rust-core";
import { settledStrokePath, type InkRenderStroke } from "./ink-strokes";

// An outline is kept with its shape key, so a changed tuning rebuilds it.
const pathCaches = new WeakMap<readonly number[], { key: string; path: Path2D }>();

// The render strokes last made per decoded page, so a remount (a Text/Ink switch) gets the
// same `points` arrays back and finds its outlines in `pathCaches`, not rebuilt.
const renderCaches = new WeakMap<
  readonly InkStroke[],
  { palette: string; hidden: ReadonlySet<number> | undefined; drawn: readonly InkRenderStroke[] }
>();

/** `toRenderStrokes`, kept per decoded page while the palette and hidden set stay the same. */
export function renderStrokesFor(
  strokes: readonly InkStroke[] | undefined,
  palette: InkPalette,
  hidden?: ReadonlySet<number>,
): readonly InkRenderStroke[] {
  if (!strokes) return readyCore().toRenderStrokes(strokes, palette, hidden);
  // The theme is read again on each mount, so the palette is compared by value.
  const key = JSON.stringify(palette);
  const hit = renderCaches.get(strokes);
  if (hit && hit.palette === key && hit.hidden === hidden) return hit.drawn;
  const drawn = readyCore().toRenderStrokes(strokes, palette, hidden);
  renderCaches.set(strokes, { palette: key, hidden, drawn });
  return drawn;
}

export function drawInkStrokes(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  strokes: readonly InkRenderStroke[],
  unitsToPx: number,
  shape?: FreedrawShape,
): void {
  ctx.setTransform(unitsToPx, 0, 0, unitsToPx, 0, 0);
  const width = ctx.canvas ? (unitsToPx > 0 ? ctx.canvas.width / unitsToPx : ctx.canvas.width) : 0;
  const height = ctx.canvas ? (unitsToPx > 0 ? ctx.canvas.height / unitsToPx : ctx.canvas.height) : 0;
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const key = freedrawShapeKey(shape);
  const renderStroke = (stroke: InkRenderStroke) => {
    const hit = pathCaches.get(stroke.points);
    let path = hit?.key === key ? hit.path : undefined;
    if (!path) {
      const d = settledStrokePath(stroke.points, stroke.width, stroke.pressures, shape);
      if (!d) return;
      path = new Path2D(d);
      pathCaches.set(stroke.points, { key, path });
    }
    ctx.globalAlpha = stroke.highlighter ? HIGHLIGHTER_ALPHA : 1;
    // The outline is a filled shape, the same one the SVG and wet paths fill.
    ctx.fillStyle = stroke.colour;
    ctx.fill(path);
  };

  for (const stroke of strokes) {
    if (!stroke.highlighter) renderStroke(stroke);
  }
  for (const stroke of strokes) {
    if (stroke.highlighter) renderStroke(stroke);
  }
  ctx.globalAlpha = 1;
}
