/**
 * A flowing note is one continuous surface: a stroke stays on the sheet it
 * started on, and the part of it past that sheet's edge is drawn on the
 * sheet beside it, shifted into that sheet's own space.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import type { InkStroke } from "@weaveforge/core";

import { printedSheetCount, seamOverflowInto, wantsSheetAfter, sheetStrokesWithOverflow, withSeamOverflow } from "../ui/ink-seam-overflow";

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

test("any ink on the last sheet asks for a blank sheet after it, so the note never needs a page added", () => {
  assert.equal(wantsSheetAfter([stroke(400, 100, 400, 200)]), true, "a stroke at the top");
  assert.equal(wantsSheetAfter([stroke(400, 2900, 400, 3100)]), true, "a stroke past the bottom");
  assert.equal(wantsSheetAfter([]), false);
  assert.equal(wantsSheetAfter(undefined), false);
});

test("the print leaves out the blank sheets kept at the end to write on, never the first", () => {
  const sheets = [{ strokes: [stroke(1, 1)] }, { strokes: [] }, { strokes: [] }];
  assert.equal(printedSheetCount(sheets, ["a", "", ""], H), 1);
  assert.equal(printedSheetCount(sheets, ["a", "", "text"], H), 3, "a sheet with text prints");
  assert.equal(printedSheetCount([{ strokes: [stroke(400, 2900, 400, 3100)] }, { strokes: [] }], ["", ""], H), 2, "ink over the seam prints");
  assert.equal(printedSheetCount([{ strokes: [] }], [""], H), 1);
});

test("an exported sheet carries what crosses its seams, as the print does", () => {
  const own = [stroke(1, 1)];
  const sheets = [{ strokes: [stroke(400, 3000)] }, { strokes: own }, { strokes: [stroke(500, -10)] }];
  const all = sheetStrokesWithOverflow(sheets, 1, H);
  assert.equal(all[0], own[0]);
  assert.deepEqual(ys(all), [[1], [30], [2960]]);
  assert.equal(sheetStrokesWithOverflow([{ strokes: own }], 0, H), own);
  assert.deepEqual(sheetStrokesWithOverflow(sheets, 5, H), []);
});
