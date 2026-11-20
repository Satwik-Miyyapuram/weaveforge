/**
 * Scrolling the ink pages the way a notebook app does: zoom about the pointer, page keys, and a mouse pan. Pure arithmetic; the hook (use-ink-scroll-nav) applies it.
 */

export interface ScrollSnapshot {
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  scrollWidth: number;
}

/** Pointer, relative to the scroller's top-left client corner. */
export interface ScrollPoint {
  x: number;
  y: number;
}

/** Keep the content under the pointer still across a zoom: the content grew by
 *  after/before, so the point under the pointer moved by the same ratio. */
export function anchoredScroll(
  before: ScrollSnapshot,
  after: { scrollHeight: number; scrollWidth: number },
  pointer: ScrollPoint,
): { top: number; left: number } {
  const ry = before.scrollHeight > 0 ? after.scrollHeight / before.scrollHeight : 1;
  const rx = before.scrollWidth > 0 ? after.scrollWidth / before.scrollWidth : 1;
  const top = (before.scrollTop + pointer.y) * ry - pointer.y;
  const left = (before.scrollLeft + pointer.x) * rx - pointer.x;
  return {
    top: Number.isFinite(top) ? Math.max(0, top) : before.scrollTop,
    left: Number.isFinite(left) ? Math.max(0, left) : before.scrollLeft,
  };
}

/** Where a page key scrolls to, or null when the key is not a scroll key. */
export function keyScrollTarget(
  key: string,
  metrics: { scrollTop: number; clientHeight: number; scrollHeight: number },
): number | null {
  const max = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const page = 0.9 * metrics.clientHeight;
  let target: number;
  switch (key) {
    case "PageDown":
      target = metrics.scrollTop + page;
      break;
    case "PageUp":
      target = metrics.scrollTop - page;
      break;
    case "Home":
      target = 0;
      break;
    case "End":
      target = max;
      break;
    default:
      return null;
  }
  return Math.min(max, Math.max(0, target));
}

/** A press that pans instead of inking: the middle mouse button, or the left one while Space is held. Mouse only; a pen's barrel button is not a pan. */
export function isPanStart(button: number, pointerType: string, spaceHeld: boolean): boolean {
  return pointerType === "mouse" && (button === 1 || (button === 0 && spaceHeld));
}
