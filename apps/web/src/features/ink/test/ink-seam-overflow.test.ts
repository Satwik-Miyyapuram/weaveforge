/**
 * A flowing note is one continuous surface: a stroke stays on the sheet it
 * started on, and the part of it past that sheet's edge is drawn on the
 * sheet beside it, shifted into that sheet's own space.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import type { InkStroke } from "@weaveforge/core";

import {
  eraserSheetAt,
  reachesPastBottom,
  seamOverflowInto,
  seamOwnerAt,
  withSeamOverflow,
} from "../ui/ink-seam-overflow";

const H = 2970;

function stroke(...points: number[]): InkStroke {
  return {
    points,
    pressures: points.filter((_, i) => i % 2 === 0).map(() => 128),
    width: 20,
    tool: "pen",
    colour: "blue",
    t0: 0,
    shape: "none",
    lineIndex: 0,
  };
}

const ys = (strokes: readonly InkStroke[]) => strokes.map((s) => s.points.filter((_, i) => i % 2 === 1));

test("a stroke past the bottom of a sheet shows at the top of the next, shifted up by a sheet", () => {
  const map = new Map([[0, [stroke(400, 2900, 400, 3100), stroke(100, 100)]]]);
  assert.deepEqual(ys(seamOverflowInto(map, 1, H)), [[-70, 130]]);
  assert.deepEqual(seamOverflowInto(map, 1, H)[0]!.points.filter((_, i) => i % 2 === 0), [400, 400]);
});

test("a stroke above the top of a sheet shows at the bottom of the one before, shifted down", () => {
  const map = new Map([[1, [stroke(400, -100, 400, 50)]]]);
  assert.deepEqual(ys(seamOverflowInto(map, 0, H)), [[2870, 3020]]);
});

test("strokes inside their sheet, and sheets two away, add nothing", () => {
  const map = new Map([
    [0, [stroke(400, 2900)]],
    [2, [stroke(400, 3100)]],
    [3, [stroke(400, -20)]],
  ]);
  assert.deepEqual(seamOverflowInto(map, 1, H), []);
});

test("both neighbours' overflow lands on the sheet between them", () => {
  const map = new Map([
    [0, [stroke(400, 3000)]],
    [2, [stroke(500, -10)]],
  ]);
  assert.deepEqual(ys(seamOverflowInto(map, 1, H)), [[30], [2960]]);
});

test("the same maps give the same arrays, so a memoised sheet does not redraw", () => {
  const page0 = [stroke(400, 3000)];
  const page1 = [stroke(1, 1)];
  const a = seamOverflowInto(new Map([[0, page0], [1, page1]]), 1, H);
  const b = seamOverflowInto(new Map([[0, page0], [1, page1]]), 1, H);
  assert.equal(a, b);
  assert.equal(withSeamOverflow(page1, a), withSeamOverflow(page1, b));
});

test("a sheet with nothing coming over keeps its own array", () => {
  const own = [stroke(1, 1)];
  assert.equal(withSeamOverflow(own, seamOverflowInto(new Map([[1, own]]), 1, H)), own);
});

test("the overflow goes after a sheet's own strokes, so hidden positions still match", () => {
  const own = [stroke(1, 1)];
  const all = withSeamOverflow(own, seamOverflowInto(new Map([[0, [stroke(400, 3000)]], [1, own]]), 1, H))!;
  assert.equal(all.length, 2);
  assert.equal(all[0], own[0]);
  assert.deepEqual(ys([all[1]!]), [[30]]);
});

test("an eraser on a stroke's overflow finds the sheet the stroke belongs to", () => {
  const map = new Map([
    [0, [stroke(400, 2900, 400, 3100)]],
    [1, [stroke(1000, 500, 1000, 600)]],
    [2, [stroke(1500, -200, 1500, 100)]],
  ]);
  // Sheet 1's top: sheet 0's stroke reaches y 130 there.
  assert.equal(seamOwnerAt(map, 1, { x: 405, y: 60 }, 10, H), 0);
  // Sheet 1's bottom: sheet 2's stroke starts 200 above sheet 2.
  assert.equal(seamOwnerAt(map, 1, { x: 1500, y: 2850 }, 10, H), 2);
  // The sheet's own stroke, or nothing, is the sheet's own business.
  assert.equal(seamOwnerAt(map, 1, { x: 1000, y: 550 }, 10, H), null);
  assert.equal(seamOwnerAt(map, 1, { x: 1800, y: 1500 }, 10, H), null);
  // Past the reach of the eraser and the nib: no hit.
  assert.equal(seamOwnerAt(map, 1, { x: 440, y: 60 }, 10, H), null);
});

test("where a sheet's own stroke and a neighbour's overflow cross, the sheet's own comes first", () => {
  const map = new Map([
    [0, [stroke(400, 2900, 400, 3100)]],
    [1, [stroke(300, 60, 500, 60)]],
  ]);
  assert.equal(seamOwnerAt(map, 1, { x: 400, y: 60 }, 10, H), null);
});

test("a stroke past the last sheet's bottom asks for one more sheet", () => {
  assert.equal(reachesPastBottom([stroke(400, 2900, 400, 3100)], H), true);
  assert.equal(reachesPastBottom([stroke(400, -100, 400, 2970)], H), false, "the top and the edge itself do not");
  assert.equal(reachesPastBottom(undefined, H), false);
});

test("an eraser swept past a sheet's edge works on the sheet it is now over", () => {
  const map = new Map([
    [0, [stroke(400, 2900, 400, 3100)]],
    [1, [stroke(1000, 100, 1000, 200)]],
  ]);
  // Inside the sheet: same answer as seamOwnerAt.
  assert.equal(eraserSheetAt(map, 0, { x: 1800, y: 1500 }, 10, H, 3), null);
  // Past sheet 0's bottom on empty paper: sheet 1.
  assert.equal(eraserSheetAt(map, 0, { x: 1800, y: 3500 }, 10, H, 3), 1);
  // Past sheet 0's bottom on sheet 0's own overflow: stays.
  assert.equal(eraserSheetAt(map, 0, { x: 400, y: 3050 }, 10, H, 3), null);
  // Past sheet 0's bottom on sheet 1's own stroke: sheet 1.
  assert.equal(eraserSheetAt(map, 0, { x: 1000, y: H + 150 }, 10, H, 3), 1);
  // Two sheets down: sheet 2.
  assert.equal(eraserSheetAt(map, 0, { x: 1800, y: 2 * H + 100 }, 10, H, 3), 2);
  // Above sheet 1's top: sheet 0, unless on sheet 1's own ink there.
  assert.equal(eraserSheetAt(map, 1, { x: 1800, y: -500 }, 10, H, 3), 0);
});

test("an eraser past the first or last sheet stays on the sheet it is on", () => {
  const map = new Map([[2, [stroke(400, 2900, 400, 3100)]]]);
  assert.equal(eraserSheetAt(map, 2, { x: 1800, y: 3500 }, 10, H, 3), null);
  assert.equal(eraserSheetAt(map, 0, { x: 1800, y: -500 }, 10, H, 3), null);
  // Past the last sheet, on its own overflow: still that sheet.
  assert.equal(eraserSheetAt(map, 2, { x: 400, y: 3050 }, 10, H, 3), null);
});
