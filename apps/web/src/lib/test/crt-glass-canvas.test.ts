/**
 * The CRT glass canvas (crt-glass-canvas): its lines must land on the same
 * device rows, as dark, as the CSS gradient it replaced.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { drawGlass, isScanlineRow } from "@/lib/theme/crt-glass-canvas";

const rows = (height: number, dpr: number) =>
  Array.from({ length: height }, (_, r) => r).filter((r) => isScanlineRow(r, dpr));

test("at 1x one row in three is a line, starting at the top", () => {
  assert.deepEqual(rows(10, 1), [0, 3, 6, 9]);
});

test("at 2x the lines are two rows thick, every six rows", () => {
  assert.deepEqual(rows(12, 2), [0, 1, 6, 7]);
});

test("at 1.5x a third of the rows are lines over a whole period", () => {
  // 3 CSS px = 4.5 device rows, so 9 rows hold two periods.
  assert.deepEqual(rows(9, 1.5), [0, 4, 5]);
  assert.equal(rows(900, 1.5).length, 300);
});

test("drawGlass paints the vignette, then one full-width bar per line row", () => {
  const fills: Array<[number, number, number, number]> = [];
  const g = {
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    fillStyle: "",
    fillRect: (x: number, y: number, w: number, h: number) => void fills.push([x, y, w, h]),
  } as unknown as CanvasRenderingContext2D;
  drawGlass(g, 40, 10, 1);
  assert.deepEqual(fills[0], [-1, -1, 2, 2]);
  assert.deepEqual(fills.slice(1), [[0, 0, 40, 1], [0, 3, 40, 1], [0, 6, 40, 1], [0, 9, 40, 1]]);
});
