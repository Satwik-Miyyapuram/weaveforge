/**
 * The CRT glass canvas (crt-glass-canvas): its lines must land on the same
 * device rows, as dark, as the CSS gradient it replaced.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  drawGlass,
  drawGlassSlice,
  glassBackingSize,
  glassSliceSize,
  isScanlineRow,
} from "@/lib/theme/crt-glass-canvas";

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

test("a strip's canvas is its slice of the glass at the same backing scale", () => {
  assert.deepEqual(glassSliceSize({ left: 0, top: 0, width: 1440, height: 900 }, 1.5), { width: 270, height: 1350 });
  assert.deepEqual(glassSliceSize({ left: 100, top: 40, width: 2, height: 0.2 }, 1), { width: 1, height: 1 });
});

test("the overlay holds the window's glass only while it is shown", () => {
  assert.deepEqual(glassBackingSize(true, 1440, 900, 1.5), { width: 270, height: 1350 });
  assert.deepEqual(glassBackingSize(false, 1440, 900, 1.5), { width: 0, height: 0 });
});

test("the overlay re-checks on a theme or scanlines switch and drops its pixels on unmount", () => {
  const source = readFileSync(fileURLToPath(new URL("../theme/crt-glass-canvas.tsx", import.meta.url)), "utf8");
  assert.match(source, /getComputedStyle\(canvas\)\.display !== "none"/);
  assert.match(source, /attributeFilter: \["data-theme", "data-scanlines"\]/);
  assert.match(source, /themeObserver\.disconnect\(\);\s*canvas\.width = 0;\s*canvas\.height = 0;/);
});

test("a strip draws the window's glass shifted to its place, so the strips read as one sheet", () => {
  const moves: Array<[number, number]> = [];
  const fills: Array<[number, number, number, number]> = [];
  const g = {
    clearRect() {},
    save() {},
    restore() {},
    translate: (x: number, y: number) => void moves.push([x, y]),
    scale() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    fillStyle: "",
    fillRect: (x: number, y: number, w: number, h: number) => void fills.push([x, y, w, h]),
  } as unknown as CanvasRenderingContext2D;
  drawGlassSlice(g, { left: 80, top: 4, width: 40, height: 6 }, 160, 10, 1);
  // Shifted by the strip's place in device rows and glass columns, then the window's glass.
  assert.deepEqual(moves[0], [-10, -4]);
  assert.deepEqual(fills.slice(1), [[0, 0, 20, 1], [0, 3, 20, 1], [0, 6, 20, 1], [0, 9, 20, 1]]);
});
