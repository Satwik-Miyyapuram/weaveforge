export interface ClientBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PixelCrop {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Maps a client-coordinate selection rectangle onto a DPR-scaled PDF <canvas>
 * pixel coordinate rectangle, clamped to the canvas bounds.
 */
export function computeCanvasCropRect(
  selection: ClientBox,
  canvasRect: ClientBox,
  canvasWidth: number,
  canvasHeight: number,
): PixelCrop | null {
  if (canvasRect.width <= 0 || canvasRect.height <= 0 || canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const ix1 = Math.max(selection.left, canvasRect.left);
  const iy1 = Math.max(selection.top, canvasRect.top);
  const ix2 = Math.min(selection.left + selection.width, canvasRect.left + canvasRect.width);
  const iy2 = Math.min(selection.top + selection.height, canvasRect.top + canvasRect.height);
  if (ix2 - ix1 < 4 || iy2 - iy1 < 4) return null;

  const scaleX = canvasWidth / canvasRect.width;
  const scaleY = canvasHeight / canvasRect.height;
  const sx = Math.max(0, Math.round((ix1 - canvasRect.left) * scaleX));
  const sy = Math.max(0, Math.round((iy1 - canvasRect.top) * scaleY));
  const sw = Math.min(canvasWidth - sx, Math.round((ix2 - ix1) * scaleX));
  const sh = Math.min(canvasHeight - sy, Math.round((iy2 - iy1) * scaleY));
  if (sw < 4 || sh < 4) return null;
  return { sx, sy, sw, sh };
}

/** Builds a clean filename for a downloaded PDF figure/equation PNG snip. */
export function snipFilename(title: string | null | undefined, pageIndex: number): string {
  const base = (title || "figure")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "figure";
  return `${base}-p${pageIndex + 1}.png`;
}

/** Formats a Markdown figure snippet with auto-caption and clickable PDF page backlink. */
export function formatFigureSnipMarkdown(opts: {
  title: string | null | undefined;
  paperId: string | null | undefined;
  pageIndex: number;
  imageRef: string;
  caption?: string;
}): string {
  const pageNum = opts.pageIndex + 1;
  const label = (opts.title || "Paper").trim();
  const caption = (opts.caption || `Figure — ${label} (p. ${pageNum})`).trim();
  const lines = [`![${caption}](${opts.imageRef})`];
  if (opts.paperId) {
    const href = `/reader?paper=${encodeURIComponent(opts.paperId)}&page=${opts.pageIndex}`;
    lines.push(`> *Source: [${label}, p. ${pageNum}](${href})*`);
  }
  return lines.join("\n");
}
