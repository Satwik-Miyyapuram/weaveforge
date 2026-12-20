/**
 * Where a PDF page lands on screen: pdf.js's PageViewport arithmetic, kept so
 * the text layer, link boxes and highlights place exactly as they did while
 * pdf.js loaded every document. PDFium supplies the page box and /Rotate.
 */

/** `[x0, y0, x1, y1]` in PDF user space. */
export type PageBox = [number, number, number, number];

export interface PageViewport {
  viewBox: PageBox;
  scale: number;
  /** Clockwise degrees, 0, 90, 180 or 270; replaces the page's /Rotate. */
  rotation: number;
  /** PDF user space to CSS pixels, `[a, b, c, d, e, f]`. */
  transform: number[];
  width: number;
  height: number;
  convertToViewportPoint(x: number, y: number): [number, number];
  convertToViewportRectangle(rect: readonly number[]): [number, number, number, number];
}

export function pageViewport(viewBox: PageBox, { scale, rotation }: { scale: number; rotation: number }): PageViewport {
  const [x0, y0, x1, y1] = viewBox;
  const centerX = (x0 + x1) / 2;
  const centerY = (y0 + y1) / 2;
  const turn = ((rotation % 360) + 360) % 360;
  // The rotation, with y flipped so the page's top is the screen's top.
  const [a, b, c, d] =
    turn === 90 ? [0, 1, 1, 0] : turn === 180 ? [-1, 0, 0, 1] : turn === 270 ? [0, -1, -1, 0] : [1, 0, 0, -1];
  const sideways = a === 0;
  const offsetX = Math.abs((sideways ? centerY - y0 : centerX - x0)) * scale;
  const offsetY = Math.abs((sideways ? centerX - x0 : centerY - y0)) * scale;
  const transform = [
    a * scale,
    b * scale,
    c * scale,
    d * scale,
    offsetX - a * scale * centerX - c * scale * centerY,
    offsetY - b * scale * centerX - d * scale * centerY,
  ];
  const point = (x: number, y: number): [number, number] => [
    transform[0]! * x + transform[2]! * y + transform[4]!,
    transform[1]! * x + transform[3]! * y + transform[5]!,
  ];
  return {
    viewBox,
    scale,
    rotation: turn,
    transform,
    width: (sideways ? y1 - y0 : x1 - x0) * scale,
    height: (sideways ? x1 - x0 : y1 - y0) * scale,
    convertToViewportPoint: point,
    convertToViewportRectangle: ([rx0 = 0, ry0 = 0, rx1 = 0, ry1 = 0]) => [...point(rx0, ry0), ...point(rx1, ry1)],
  };
}
