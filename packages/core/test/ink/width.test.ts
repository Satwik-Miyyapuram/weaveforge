/**
 * Nib widths in 0.1 mm — the unit trap §6.3 warns about.
 *
 * The reader's helpers clamp to `[0.75, 24]` PDF units; read as 0.1 mm that turns
 * a 6 mm highlighter into a 2.4 mm pen. These tests exist to keep that from
 * creeping back in through a re-export. Edge cases live in the wf-core ink tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { INK_HIGHLIGHTER_MIN_WIDTH, INK_HIGHLIGHTER_WIDTH, INK_HIGHLIGHTER_WIDTHS, INK_MAX_WIDTH, INK_MIN_WIDTH, INK_PEN_WIDTH, INK_PEN_WIDTHS, INK_PRESSURE_MAX_FACTOR, INK_VELOCITY_TAPER } from "../../src/ink/parts.js";
import { rust } from "../../src/shared/rust.js";

test("a 6 mm highlighter survives clamping, which the reader's clamp would eat", () => {
  assert.equal(INK_HIGHLIGHTER_WIDTH, 60, "6 mm is 60 tenths of a millimetre");
  assert.equal(rust().clampInkNoteWidth(INK_HIGHLIGHTER_WIDTH), 60);
  assert.equal(rust().nibWidth(INK_HIGHLIGHTER_WIDTH), INK_HIGHLIGHTER_WIDTH);
  assert.equal(rust().clampInkNoteWidth(INK_MIN_WIDTH - 1), INK_MIN_WIDTH);
  assert.equal(rust().clampInkNoteWidth(Number.NaN), INK_PEN_WIDTH);
});

test("the highlighter sizes sit clear of every pen width", () => {
  for (const width of INK_PEN_WIDTHS) assert.ok(width < INK_HIGHLIGHTER_MIN_WIDTH, `${width} is a pen`);
  for (const width of INK_HIGHLIGHTER_WIDTHS) {
    assert.ok(width >= INK_HIGHLIGHTER_MIN_WIDTH && width <= INK_MAX_WIDTH, `${width} is a drawable highlighter`);
  }
  assert.ok((INK_HIGHLIGHTER_WIDTHS as readonly number[]).includes(INK_HIGHLIGHTER_WIDTH));
});

test("pressure and speed shape the rendered width", () => {
  assert.equal(rust().inkPressureFactor(0.5), 1, "a mouse reports 0.5");
  assert.equal(rust().inkPressureFactor(1), INK_PRESSURE_MAX_FACTOR);
  assert.equal(rust().inkVelocityFactor(400, 4), 1 - INK_VELOCITY_TAPER);
  assert.equal(rust().inkVelocityBetween(0, 0, 0, 30, 40, 10), 5);
  assert.equal(rust().nibWidth(INK_PEN_WIDTH, 0.5, 0), INK_PEN_WIDTH);
  assert.ok(rust().nibWidth(INK_PEN_WIDTH, 1, 10) < rust().nibWidth(INK_PEN_WIDTH, 1, 0), "speed thins what pressure widened");
  assert.ok(rust().strokeBaseWidth([1, 1], INK_PEN_WIDTH) > INK_PEN_WIDTH);
  assert.equal(rust().strokeBaseWidth([], INK_HIGHLIGHTER_WIDTH), INK_HIGHLIGHTER_WIDTH);
});
