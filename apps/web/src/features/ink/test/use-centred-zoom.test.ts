/**
 * The bar's zoom buttons zoom about the middle of the view, as Ctrl+wheel zooms
 * about the pointer: on a canvas board, what was on show stays on show instead
 * of flying off to the top-left or bottom-right.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { renderHook } from "@/lib/test/react-harness";
import { useCentredZoom } from "../ui/use-ink-scroll-nav";

const g = globalThis as { requestAnimationFrame?: unknown };
let frames: (() => void)[] = [];
let savedFrame: unknown;

beforeEach(() => {
  frames = [];
  savedFrame = g.requestAnimationFrame;
  g.requestAnimationFrame = (fn: () => void) => frames.push(fn);
});

afterEach(() => {
  g.requestAnimationFrame = savedFrame;
});

function runFrames() {
  for (let i = 0; i < 10 && frames.length > 0; i++) frames.shift()!();
}

/** A board scroller whose content is `size * zoom` a side, clamped like a browser's. */
function board(size: number) {
  const el = {
    clientWidth: 1000,
    clientHeight: 600,
    scrollWidth: size,
    scrollHeight: size,
    top: 0,
    left: 0,
    get scrollTop() {
      return this.top;
    },
    set scrollTop(v: number) {
      this.top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight));
    },
    get scrollLeft() {
      return this.left;
    },
    set scrollLeft(v: number) {
      this.left = Math.max(0, Math.min(v, this.scrollWidth - this.clientWidth));
    },
  };
  return el;
}

test("zooming out keeps the board point at the view's middle in the middle", async () => {
  const el = board(10000);
  el.scrollLeft = 4500;
  el.scrollTop = 4700;
  let zoom = 1;
  const setZoom = (next: number) => {
    zoom = next;
    // The browser clamps the scroll as the content shrinks, before the anchor runs.
    el.scrollWidth = el.scrollHeight = 10000 * zoom;
    el.scrollLeft = el.left;
    el.scrollTop = el.top;
  };
  const hook = await renderHook(() => useCentredZoom({ current: el as unknown as HTMLDivElement }, setZoom), {});
  hook.current(0.5);
  runFrames();
  // The middle was board point (5000, 5000); at half zoom it sits at 2500 css.
  assert.equal(el.scrollLeft + el.clientWidth / 2, 2500);
  assert.equal(el.scrollTop + el.clientHeight / 2, 2500);
});

test("zooming in keeps the middle in the middle too", async () => {
  const el = board(10000);
  el.scrollLeft = 4500;
  el.scrollTop = 4700;
  const setZoom = (next: number) => {
    el.scrollWidth = el.scrollHeight = 10000 * next;
  };
  const hook = await renderHook(() => useCentredZoom({ current: el as unknown as HTMLDivElement }, setZoom), {});
  hook.current(2);
  runFrames();
  assert.equal(el.scrollLeft + el.clientWidth / 2, 10000);
  assert.equal(el.scrollTop + el.clientHeight / 2, 10000);
});

test("with no scroller yet it still sets the zoom", async () => {
  let zoom = 1;
  const hook = await renderHook(() => useCentredZoom({ current: null }, (next: number) => void (zoom = next)), {});
  hook.current(1.5);
  assert.equal(zoom, 1.5);
});
