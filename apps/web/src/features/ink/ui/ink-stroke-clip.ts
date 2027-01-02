"use client";

/**
 * Copied strokes leave as a picture, the way OneNote's do: another app pastes
 * the PNG, and WeaveForge finds the strokes' own clip text riding in the
 * picture's HTML and pastes real, editable strokes. The picture is drawn in
 * the light theme's colours, since it lands on other apps' white pages.
 */
import type { InkStroke } from "@weaveforge/core";

import { readyCore, toWasmInkStrokes } from "@/lib/rust-core";
import { blobToDataUrl } from "@/lib/parts";
import { readInkTuning } from "../application/ink-tuning";
import { INK_RENDER_COLOURS } from "../render/parts-1";
import { drawInkStrokes } from "./ink-page-canvas";

const CLIP_ATTRIBUTE = "data-weaveforge-ink";
/** Pixels per 0.1 mm: about 300 dpi, print-sharp when pasted at its own size. */
const CLIP_SCALE = 1.2;
/** No side of the picture past this many pixels, however big the selection. */
const CLIP_MAX_SIDE = 4096;

const escapeAttribute = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const unescapeAttribute = (text: string): string =>
  text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** The `<img>` that carries both the picture and the strokes. */
export function strokeClipHtml(pngDataUrl: string, clip: string): string {
  return `<img src="${escapeAttribute(pngDataUrl)}" alt="Ink" ${CLIP_ATTRIBUTE}="${escapeAttribute(clip)}">`;
}

/** The strokes' clip text inside copied HTML, or `null` when it holds none. */
export function strokeClipFromHtml(html: string | null | undefined): string | null {
  if (!html) return null;
  const match = new RegExp(`${CLIP_ATTRIBUTE}="([^"]*)"`).exec(html);
  return match?.[1] !== undefined ? unescapeAttribute(match[1]) : null;
}

export const isStrokeClipHtml = (html: string | null | undefined): boolean => strokeClipFromHtml(html) !== null;

/** The box, in 0.1 mm, that holds every point with the widest nib around it. */
export function strokesBox(strokes: readonly InkStroke[]): { x: number; y: number; width: number; height: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let nib = 0;
  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    nib = Math.max(nib, stroke.width);
    for (let i = 0; i + 1 < stroke.points.length; i += 2) {
      const x = stroke.points[i] ?? 0;
      const y = stroke.points[i + 1] ?? 0;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (minX === Infinity) return null;
  return { x: minX - nib, y: minY - nib, width: maxX - minX + 2 * nib, height: maxY - minY + 2 * nib };
}

const moved = (stroke: InkStroke, dx: number, dy: number): InkStroke => ({
  ...stroke,
  points: stroke.points.map((v, i) => (i % 2 === 0 ? v - dx : v - dy)),
});

/** The strokes cropped to their box, as a transparent PNG; `null` for none. */
async function strokesPng(strokes: readonly InkStroke[]): Promise<Blob | null> {
  const box = strokesBox(strokes);
  if (!box) return null;
  const scale = Math.min(CLIP_SCALE, CLIP_MAX_SIDE / Math.max(box.width, box.height));
  const drawn = readyCore().toRenderStrokes(
    strokes.map((s) => moved(s, box.x, box.y)),
    INK_RENDER_COLOURS,
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(box.width * scale));
  canvas.height = Math.max(1, Math.ceil(box.height * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  drawInkStrokes(context, drawn, scale, readInkTuning());
  return new Promise<Blob | null>((resolve) =>
    canvas.toBlob((blob) => {
      // Drop the backing store now, not at the next collection.
      canvas.width = 0;
      canvas.height = 0;
      resolve(blob);
    }, "image/png"),
  );
}

/**
 * Put the strokes on the clipboard as a picture with their clip text inside.
 * Where the clipboard takes no pictures, the clip text goes alone, as before.
 */
export async function writeStrokeClip(strokes: readonly InkStroke[]): Promise<void> {
  const clip = readyCore().strokeClipText(toWasmInkStrokes(strokes));
  const png = typeof ClipboardItem === "undefined" ? null : await strokesPng(strokes);
  if (!png) {
    await navigator.clipboard.writeText(clip);
    return;
  }
  const html = strokeClipHtml(await blobToDataUrl(png), clip);
  await navigator.clipboard.write([
    new ClipboardItem({
      "image/png": png,
      "text/html": new Blob([html], { type: "text/html" }),
    }),
  ]);
}
