/**
 * A flowing note flips its live sheet as it scrolls; a press on the ink
 * canvas (an eraser sweep, a lasso, a drag) holds the flip until it lifts,
 * so one gesture never mixes two sheets' origins.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { renderHook } from "@/lib/test/react-harness";
import { deferWhileHeld, useCanvasPress } from "../ui/use-ink-layout";

type Listener = (event: unknown) => void;
const g = globalThis as { window?: unknown; requestAnimationFrame?: unknown };
let listeners: Record<string, Listener[]> = {};
let saved: { window: unknown; raf: unknown };
let frames: (() => void)[] = [];

beforeEach(() => {
  listeners = {};
  frames = [];
  saved = { window: g.window, raf: g.requestAnimationFrame };
  g.window = {
    addEventListener: (type: string, fn: Listener) => void (listeners[type] ??= []).push(fn),
    removeEventListener: (type: string, fn: Listener) => {
      listeners[type] = (listeners[type] ?? []).filter((l) => l !== fn);
    },
  };
  g.requestAnimationFrame = (fn: () => void) => frames.push(fn);
});
afterEach(() => {
  g.window = saved.window;
  g.requestAnimationFrame = saved.raf;
});

const canvas = { contains: (node: unknown) => node === canvas };
const elsewhere = {};
const fire = (type: string, target: unknown, pointerId = 1) => {
  for (const l of listeners[type] ?? []) l({ target, pointerId });
};
const runFrames = () => {
  const now = frames;
  frames = [];
  for (const fn of now) fn();
};

async function mount() {
  const released: number[] = [];
  const h = await renderHook(
    () => useCanvasPress({ current: canvas as unknown as HTMLElement }, () => released.push(1)),
    undefined,
  );
  return { h, released };
}

test("a press on the canvas is held until it lifts, then the flip is checked again", async () => {
  const { h, released } = await mount();
  assert.equal(h.current(), false);
  fire("pointerdown", canvas);
  assert.equal(h.current(), true);
  fire("pointerup", canvas);
  assert.equal(h.current(), false);
  // A frame on, so a pen session that ends on the same lift has ended too.
  assert.deepEqual(released, []);
  runFrames();
  assert.deepEqual(released, [1]);
  await h.unmount();
});

test("a press elsewhere holds nothing", async () => {
  const { h, released } = await mount();
  fire("pointerdown", elsewhere);
  assert.equal(h.current(), false);
  fire("pointerup", elsewhere);
  runFrames();
  assert.deepEqual(released, []);
  await h.unmount();
});

test("two fingers: held until the last one lifts; a cancel lifts too", async () => {
  const { h, released } = await mount();
  fire("pointerdown", canvas, 1);
  fire("pointerdown", canvas, 2);
  fire("pointerup", canvas, 1);
  assert.equal(h.current(), true);
  fire("pointercancel", canvas, 2);
  assert.equal(h.current(), false);
  runFrames();
  assert.deepEqual(released, [1]);
  await h.unmount();
});

test("the scroll flip waits for the press", () => {
  const layout = readFileSync(fileURLToPath(new URL("../ui/use-ink-layout.ts", import.meta.url)), "utf8");
  assert.match(layout, /deferWhileHeld\(flip, \(\) => deps\.sessionActive\(\) \|\| pressHeld\(\)\)/);
  assert.match(layout, /recheckRef\.current = held\.release;/);
});

test("a press that saw no scroll leaves the pen's page live after it lifts", () => {
  // The pen flipped to the page under it; the centre page must not win it back.
  let held = true;
  const checks: number[] = [];
  const flip = deferWhileHeld(() => checks.push(1), () => held);
  held = false;
  flip.release();
  assert.deepEqual(checks, []);
});

test("a scroll held off by a press is checked once when it lifts", () => {
  let held = true;
  const checks: number[] = [];
  const flip = deferWhileHeld(() => checks.push(1), () => held);
  flip.run();
  flip.run();
  assert.deepEqual(checks, []);
  held = false;
  flip.release();
  flip.release();
  assert.deepEqual(checks, [1]);
  flip.run();
  assert.deepEqual(checks, [1, 1]);
});
