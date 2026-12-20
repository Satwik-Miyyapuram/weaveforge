/**
 * Line segmentation: which strokes a recogniser is handed as one line (§5.4).
 *
 * Boundary smoke checks; the segmentation edge cases live in the wf-core ink tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { type InkStroke } from "../../src/ink/parts-2.js";
import { rust } from "../../src/shared/rust.js";

/** A stroke of 8 points along a row centred on `y`. */
function row(y: number, t0: number, options: Partial<InkStroke> = {}): InkStroke {
  const points: number[] = [];
  for (let i = 0; i < 8; i += 1) points.push(100 + i * 12, y + (i % 2 === 0 ? -6 : 6));
  return rust().makeInkStroke({
    points,
    pressures: points.map((_value, index) => 100 + index * 8),
    t0,
    ...options,
  });
}

test("rows become lines top to bottom, and highlighters are never segmented", () => {
  assert.deepEqual(rust().inkStrokeBand(row(500, 0)), [494, 506]);
  const strokes = [row(300, 0), row(302, 400), row(300, 450, { tool: "highlighter", width: 60 }), row(600, 1_600)];
  const { lines, lineOfStroke } = rust().segmentInkLines(strokes);
  assert.deepEqual(lines.map((line) => line.yBand), [[294, 308], [594, 606]]);
  assert.deepEqual(lineOfStroke, [0, 0, -1, 1]);
  assert.deepEqual(rust().segmentInkLines([]), { lines: [], lineOfStroke: [] });
});

test("applying a segmentation groups strokes and records each line", () => {
  const strokes = [row(300, 0), row(302, 300), row(600, 1_200)];
  const segmentation = rust().segmentInkLines(strokes);
  const { strokes: grouped, lines } = rust().applyInkSegmentation(strokes, segmentation, [
    { text: "Drop the β sweep", confidence: 0.93 },
  ]);
  assert.deepEqual(grouped.map((stroke) => stroke.lineIndex), [0, 0, 1]);
  assert.deepEqual(lines.map((line) => [line.text, line.strokeStart, line.strokeCount, line.confidence]), [
    ["Drop the β sweep", 0, 2, 0.93],
    ["", 2, 1, 0],
  ]);
  assert.equal(rust().inkLineStrokes(grouped, lines[0]!).length, 2);
});
