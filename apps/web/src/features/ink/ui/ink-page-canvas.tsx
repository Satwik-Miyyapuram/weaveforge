"use client";

/** Static ink drawn to a single 2D canvas instead of SVG paths. */

import { memo, useLayoutEffect, useMemo, useRef } from "react";
import type { InkStroke } from "@weaveforge/core";
import { INK_RENDER_COLOURS, backingRatio, type InkPalette } from "../render/parts-1";
import { HIGHLIGHTER_ALPHA } from "../render/canvas-renderer";
import { freedrawShapeKey, zoomedShape, type FreedrawShape } from "../render/freedraw-shape";
import { readInkTuning } from "../application/ink-tuning";
import { perfEnd, perfStart } from "@/lib/parts-2";
import { readyCore } from "@/lib/rust-core";
import { settledStrokePath, type InkRenderStroke } from "./ink-strokes";

export interface InkPageCanvasProps {
  strokes?: readonly InkStroke[];
  /** Page size in page units (0.1 mm): the strokes' own space. */
  pageSize: { width: number; height: number };
  /** Fit scale: CSS pixels per page unit. */
  scale: number;
  palette?: InkPalette;
  /** Positions in `strokes` left out. */
  hidden?: ReadonlySet<number>;
  /**
   * The live page sits over this one and draws the same ink: hidden and given
   * no pixels, so no copy nobody sees is kept; it repaints when uncovered.
   */
  covered?: boolean;
}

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

const FILL: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  pointerEvents: "none",
  zIndex: 1,
};

const COVERED: React.CSSProperties = { ...FILL, visibility: "hidden" };

export type InkCanvasMode = "bitmaprenderer" | "2d";

export function chooseCanvasMode(canvas: HTMLCanvasElement): InkCanvasMode {
  // Bitmap mode needs OffscreenCanvas and an ImageBitmapRenderingContext.
  if (typeof OffscreenCanvas !== "undefined") {
    const ctx = canvas.getContext("bitmaprenderer");
    if (ctx) return "bitmaprenderer";
  }
  return "2d";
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

export function paintInkCanvas(
  canvas: HTMLCanvasElement,
  drawn: readonly InkRenderStroke[],
  width: number,
  height: number,
  unitsToPx: number,
  mode: InkCanvasMode,
  shape?: FreedrawShape,
): void {
  if (width <= 0 || height <= 0 || drawn.length === 0) return;

  if (mode === "bitmaprenderer" && typeof OffscreenCanvas !== "undefined") {
    const bitmapCtx = canvas.getContext("bitmaprenderer") as ImageBitmapRenderingContext | null;
    if (!bitmapCtx) return;
    // Offscreen single-buffer draw avoids Chrome keeping two backing stores for 2D.
    const off = new OffscreenCanvas(width, height);
    const offCtx = off.getContext("2d");
    if (!offCtx) return;
    const t = perfStart();
    drawInkStrokes(offCtx, drawn, unitsToPx, shape);
    perfEnd("ink:page-paint", t, drawn.length);
    // Size the DOM canvas before transferring the image bitmap.
    canvas.width = width;
    canvas.height = height;
    bitmapCtx.transferFromImageBitmap(off.transferToImageBitmap());
    // Zero offscreen canvas size to release its backing store immediately.
    off.width = 0;
    off.height = 0;
    return;
  }

  // 2D fallback path when OffscreenCanvas is unavailable.
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.width = width;
  canvas.height = height;
  const t = perfStart();
  drawInkStrokes(ctx, drawn, unitsToPx, shape);
  perfEnd("ink:page-paint", t, drawn.length);
}

export function releaseInkCanvas(
  canvas: HTMLCanvasElement,
  mode: InkCanvasMode,
): void {
  if (mode === "bitmaprenderer") {
    // Detach image bitmap before releasing the canvas backing store.
    const bitmapCtx = canvas.getContext("bitmaprenderer") as ImageBitmapRenderingContext | null;
    bitmapCtx?.transferFromImageBitmap(null);
  }
  // Zero dimensions to drop the backing store immediately.
  canvas.width = 0;
  canvas.height = 0;
}

export const InkPageCanvas = memo(function InkPageCanvas({
  strokes,
  pageSize,
  scale,
  palette = INK_RENDER_COLOURS,
  hidden,
  covered,
}: InkPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modeRef = useRef<InkCanvasMode | null>(null);

  const drawn = useMemo(() => renderStrokesFor(strokes, palette, hidden), [strokes, palette, hidden]);

  const hasDrawn = drawn.length > 0;

  // Release backing store on unmount or when strokes clear to empty.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !hasDrawn) return;
    if (!modeRef.current) {
      modeRef.current = chooseCanvasMode(canvas);
    }
    const mode = modeRef.current;
    return () => {
      releaseInkCanvas(canvas, mode);
      modeRef.current = null;
    };
  }, [hasDrawn]);

  // Redraw when strokes, scale, or page size change.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || drawn.length === 0) return;
    if (!modeRef.current) {
      modeRef.current = chooseCanvasMode(canvas);
    }
    // The live page draws this ink: keep no pixels under it. Uncovering repaints
    // before the browser paints, so the page still shows at once.
    if (covered) {
      releaseInkCanvas(canvas, modeRef.current);
      return;
    }
    const cssWidth = pageSize.width * scale;
    const cssHeight = pageSize.height * scale;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    // A board-sized page would otherwise ask the GPU for gigabytes.
    const ratio = backingRatio(cssWidth, cssHeight, dpr);
    const width = Math.round(cssWidth * ratio);
    const height = Math.round(cssHeight * ratio);
    // Read at each paint, not per render, so a tuning change shows from the next paint.
    paintInkCanvas(canvas, drawn, width, height, scale * ratio, modeRef.current, zoomedShape(readInkTuning(), scale));
  }, [drawn, pageSize.width, pageSize.height, scale, covered]);

  if (drawn.length === 0) return null;

  return (
    <canvas
      ref={canvasRef}
      className="ink-strokes-static"
      style={covered ? COVERED : FILL}
    />
  );
});
