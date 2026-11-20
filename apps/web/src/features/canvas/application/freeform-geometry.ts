/**
 * Sizes and view maths for the freeform page. Pure: no DOM, no React, so the
 * node tests can check every rule without a browser.
 */

export const TEXT_WIDTH = 320;
export const PICTURE_MAX_WIDTH = 640;
export const MIN_SIZE = 40;
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 4;
const TEXT_HEIGHT = 40;

/** The page's pan and zoom: a page point `p` shows at screen `x + p.x * zoom`. */
export interface PageView {
  x: number;
  y: number;
  zoom: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Where a new text box goes: at the pointer, on whole page pixels. */
export function placeText(at: { x: number; y: number }): Size & { x: number; y: number } {
  return { x: Math.round(at.x), y: Math.round(at.y), width: TEXT_WIDTH, height: TEXT_HEIGHT };
}

/** A picture's starting size: its natural size, capped at 640 wide, aspect kept. */
export function pictureSize(natural: Size): Size {
  const width = Math.max(MIN_SIZE, natural.width);
  const height = Math.max(MIN_SIZE, natural.height);
  if (width <= PICTURE_MAX_WIDTH) return { width: Math.round(width), height: Math.round(height) };
  return { width: PICTURE_MAX_WIDTH, height: Math.round((height * PICTURE_MAX_WIDTH) / width) };
}

/** A corner drag: the width follows the drag, the height follows the width, neither below the minimum. */
export function resizeKeepAspect(start: Size, dx: number): Size {
  const ratio = start.height / start.width;
  let width = Math.max(MIN_SIZE, Math.round(start.width + dx));
  let height = Math.round(width * ratio);
  if (height < MIN_SIZE) {
    height = MIN_SIZE;
    width = Math.round(height / ratio);
  }
  return { width, height };
}

/** A right-edge drag: only the width changes, never below the minimum. */
export function resizeWidth(startWidth: number, dx: number): number {
  return Math.max(MIN_SIZE, Math.round(startWidth + dx));
}

/** A screen point (relative to the surface) as a page point. */
export function screenToPage(view: PageView, screen: { x: number; y: number }): { x: number; y: number } {
  return { x: (screen.x - view.x) / view.zoom, y: (screen.y - view.y) / view.zoom };
}

/**
 * The view that shows every box inside the viewport, `margin` screen pixels in
 * from each edge, centred. Small content stays at 100% rather than being
 * blown up; nothing to show means the start view.
 */
export function fitView(
  boxes: readonly (Size & { x: number; y: number })[],
  viewport: Size,
  margin = 40,
): PageView {
  if (boxes.length === 0) return { x: 0, y: 0, zoom: 1 };
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  const room = { width: Math.max(1, viewport.width - 2 * margin), height: Math.max(1, viewport.height - 2 * margin) };
  const fit = Math.min(room.width / Math.max(1, right - left), room.height / Math.max(1, bottom - top));
  const zoom = Math.max(ZOOM_MIN, Math.min(1, fit));
  return {
    zoom,
    x: viewport.width / 2 - ((left + right) / 2) * zoom,
    y: viewport.height / 2 - ((top + bottom) / 2) * zoom,
  };
}

/**
 * Two fingers on the page (I15): the zoom follows the change in their spread
 * and the page point that was under their midpoint at the start stays under
 * it. Equal spreads are a plain pan; a start spread of 0 keeps the zoom.
 */
export function pinchView(
  start: PageView,
  startMid: { x: number; y: number },
  startSpread: number,
  mid: { x: number; y: number },
  spread: number,
): PageView {
  const factor = startSpread > 0 ? spread / startSpread : 1;
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, start.zoom * factor));
  const page = screenToPage(start, startMid);
  return { zoom, x: mid.x - page.x * zoom, y: mid.y - page.y * zoom };
}

/** Zooms by `factor` around the screen point, so the page point under it stays put. */
export function zoomAt(view: PageView, screen: { x: number; y: number }, factor: number): PageView {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, view.zoom * factor));
  const page = screenToPage(view, screen);
  return { zoom, x: screen.x - page.x * zoom, y: screen.y - page.y * zoom };
}
