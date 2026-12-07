/**
 * A flowing note is one tall page while it is written on; its sheets are
 * cut only to be stored and printed. Merge then split must give every
 * sheet back unchanged, and a stroke belongs to the sheet it starts on.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import type { InkLineRecord, InkPage, InkStroke } from "@weaveforge/core";

import { mergeSheets, splitLiveSheets, splitSheets } from "../application/ink-flowing-surface";

const H = 2970;

function stroke(lineIndex: number, ...points: number[]): InkStroke {
  return {
    points,
    pressures: points.filter((_, i) => i % 2 === 0).map(() => 128),
    width: 20,
    tool: "pen",
    colour: "blue",
    t0: 0,
    shape: "none",
    lineIndex,
  };
}

function line(strokeStart: number, strokeCount: number, yMin: number, yMax: number, text: string): InkLineRecord {
  return { strokeStart, strokeCount, yMin, yMax, text, confidence: 0.9 };
}

function sheet(strokes: InkStroke[], lines: InkLineRecord[] = []): InkPage {
  return { width: 2100, height: H, paper: "blank", background: 0, strokes, lines };
}

const ys = (strokes: readonly InkStroke[]) => strokes.map((s) => s.points.filter((_, i) => i % 2 === 1));

test("sheets merge into one tall page, each shifted down by the sheets above it", () => {
  const merged = mergeSheets([sheet([stroke(-1, 10, 100)]), sheet([]), sheet([stroke(-1, 20, 50, 30, 60)])], H);
  assert.equal(merged.height, 3 * H);
  assert.equal(merged.width, 2100);
  assert.deepEqual(ys(merged.strokes), [[100], [2 * H + 50, 2 * H + 60]]);
});

test("merge then split gives every sheet back, lines and line indices included", () => {
  const sheets = [
    sheet([stroke(0, 10, 100), stroke(0, 20, 110), stroke(-1, 5, 2000)], [line(0, 2, 90, 120, "hello")]),
    sheet([]),
    sheet([stroke(-1, 7, 7), stroke(0, 30, 300)], [line(1, 1, 290, 310, "world")]),
  ];
  const back = splitSheets(mergeSheets(sheets, H), H, 3);
  assert.deepEqual(back, sheets);
});

test("a stroke drawn across a seam stays whole on the sheet it started on", () => {
  const merged = { ...sheet([]), height: 2 * H, strokes: [stroke(-1, 400, 2900, 400, 3100)] };
  const [first, second] = splitSheets(merged, H, 2);
  assert.deepEqual(ys(first!.strokes), [[2900, 3100]]);
  assert.equal(second!.strokes.length, 0);
});

test("a stroke started above the first sheet or below the last goes to that sheet", () => {
  const merged = { ...sheet([]), height: 2 * H, strokes: [stroke(-1, 1, -50), stroke(-1, 1, 2 * H + 40)] };
  const [first, second] = splitSheets(merged, H, 2);
  assert.deepEqual(ys(first!.strokes), [[-50]]);
  assert.deepEqual(ys(second!.strokes), [[H + 40]]);
});

test("strokes drawn after load land on their sheets in drawing order", () => {
  const merged = mergeSheets([sheet([stroke(-1, 1, 10)]), sheet([stroke(-1, 1, 20)])], H);
  const drawn = { ...merged, strokes: [...merged.strokes, stroke(-1, 1, 30), stroke(-1, 1, H + 40)] };
  const [first, second] = splitSheets(drawn, H, 2);
  assert.deepEqual(ys(first!.strokes), [[10], [30]]);
  assert.deepEqual(ys(second!.strokes), [[20], [40]]);
});

test("a line whose strokes no longer sit together on one sheet is dropped, its strokes unlined", () => {
  const sheets = [sheet([stroke(0, 10, 100), stroke(0, 20, 110)], [line(0, 2, 90, 120, "hi")])];
  const merged = mergeSheets([...sheets, sheet([])], H);
  // The second stroke of the line was erased and a new stroke drawn in its place.
  const edited = { ...merged, strokes: [merged.strokes[0]!, stroke(-1, 1, H + 5), stroke(-1, 1, 130)] };
  const [first] = splitSheets(edited, H, 2);
  assert.equal(first!.lines.length, 0);
  assert.ok(first!.strokes.every((s) => s.lineIndex === -1));
});

test("an empty merged page splits into empty sheets", () => {
  const back = splitSheets({ ...sheet([]), height: 3 * H }, H, 3);
  assert.equal(back.length, 3);
  assert.ok(back.every((s) => s.strokes.length === 0 && s.lines.length === 0 && s.height === H));
});

test("the live list splits per sheet, every sheet present, held strokes left out", () => {
  const live = [stroke(-1, 1, 10), stroke(-1, 1, H + 20), stroke(-1, 1, H + 30)];
  const sheets = splitLiveSheets(live, [4, 5, 6], new Set([6]), H, 3);
  assert.equal(sheets.length, 3);
  assert.deepEqual(ys(sheets[0]!), [[10]]);
  assert.deepEqual(ys(sheets[1]!), [[20]]);
  assert.deepEqual(sheets[2], []);
});
