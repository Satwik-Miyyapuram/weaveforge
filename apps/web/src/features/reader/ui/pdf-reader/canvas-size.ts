/**
 * The CSS and backing-pixel size of a page canvas, so the pixels are exactly
 * the CSS size times the device pixel ratio.
 *
 * Flooring both sides on their own breaks that at fractional ratios: 815 CSS
 * pixels at 1.5x is 1222.5 device pixels against a 1223-pixel canvas, and the
 * browser resamples the whole page, which blurs the text. Writing the ratio as
 * a small fraction num/den and trimming the CSS size to a multiple of den
 * (at most den - 1 pixels of page margin) makes the pair exact, as pdf.js's own
 * viewer does.
 */
export interface CanvasSize {
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

/** The ratio as num/den with den <= 8, or null when no small fraction is close. */
function smallFraction(ratio: number): [number, number] | null {
  for (let den = 1; den <= 8; den++) {
    const num = Math.round(ratio * den);
    if (Math.abs(num / den - ratio) < 1e-3) return [num, den];
  }
  return null;
}

/**
 * The most backing pixels one page canvas may hold (pdf.js's maxCanvasPixels).
 * Past the browser's own limit a canvas renders blank, and the reader keeps a
 * few pages painted at once, so each stays at 32 MB: A4 still paints sharp at
 * 150% on a 2x display. A zoomed-in page past it gets fewer pixels and CSS
 * scales it up, a little soft but never blank.
 */
export const MAX_CANVAS_PIXELS = 8_388_608;

export function canvasSize(
  width: number,
  height: number,
  ratio: number,
  maxPixels: number = MAX_CANVAS_PIXELS,
): CanvasSize {
  let r = ratio > 0 ? ratio : 1;
  const area = Math.floor(width) * Math.floor(height);
  if (area > 0 && area * r * r > maxPixels) {
    // Floored below, so the cap holds; no exact fraction, the page is being upscaled anyway.
    r = Math.sqrt(maxPixels / area);
    const cssWidth = Math.floor(width);
    const cssHeight = Math.floor(height);
    return {
      cssWidth,
      cssHeight,
      pixelWidth: Math.max(1, Math.floor(cssWidth * r)),
      pixelHeight: Math.max(1, Math.floor(cssHeight * r)),
    };
  }
  const fraction = smallFraction(r);
  if (!fraction) {
    const cssWidth = Math.floor(width);
    const cssHeight = Math.floor(height);
    return { cssWidth, cssHeight, pixelWidth: Math.floor(cssWidth * r), pixelHeight: Math.floor(cssHeight * r) };
  }
  const [num, den] = fraction;
  const cssWidth = Math.floor(width) - (Math.floor(width) % den);
  const cssHeight = Math.floor(height) - (Math.floor(height) % den);
  return { cssWidth, cssHeight, pixelWidth: (cssWidth / den) * num, pixelHeight: (cssHeight / den) * num };
}
