/**
 * A painted page is shown as an <img>, not a <canvas>. Chromium composites
 * every 2D canvas into a GPU layer of its own, and everything painted over it
 * (text layer, annotations, the writing margin, the page seams) was lifted
 * into one too: 18 layers on a two-page view. An <img> paints into the
 * scroller's tiles. The page is drawn offscreen and handed over as a PNG.
 */

/**
 * Encodes `canvas` and shows it in `img` at the CSS size. False when the page
 * went stale while encoding (evicted, or a newer render started) or would not
 * encode; `img` is then left as it was.
 */
export async function showPageBitmap(
  img: HTMLImageElement,
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
  isStale: () => boolean,
): Promise<boolean> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob || isStale()) return false;
  const url = URL.createObjectURL(blob);
  // The old picture stays up until the new one has loaded, so a zoom does not flash white.
  img.src = url;
  let decoded = true;
  try {
    await img.decode();
  } catch {
    // Replaced or cleared before it decoded; the newer src owns the img.
    decoded = false;
  }
  // A loaded img keeps its picture; holding the URL would only keep a second copy alive.
  URL.revokeObjectURL(url);
  if (!decoded || isStale()) return false;
  img.style.width = `${cssWidth}px`;
  img.style.height = `${cssHeight}px`;
  return true;
}

/** Drops an evicted page's picture. */
export function clearPageBitmap(img: HTMLImageElement): void {
  img.removeAttribute("src");
}
