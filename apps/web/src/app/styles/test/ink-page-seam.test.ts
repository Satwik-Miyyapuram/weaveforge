/**
 * The page seam is a faint print hint under the ink: a stroke written across
 * it draws over the dashes, so a flowing note reads as one surface.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../editor-workspace.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.notEqual(at, -1, `missing rule ${selector}`);
  return css.slice(at, css.indexOf("}", at));
};
const z = (selector: string) => Number(/z-index: (-?\d+);/.exec(rule(selector))?.[1]);

test("the seam sits under the live layer and the page's committed strokes", () => {
  assert.ok(z(".ink-page-break") < z(".ink-strokes-static"));
  assert.ok(z(".ink-page-break") < z(".ink-live-layer"));
});

test("a one-sheet note's seam is a helper line over the ink, under the chip and the wet ink", () => {
  const over = z(".ink-page-break.is-overlay");
  assert.ok(over > z(".ink-strokes-static"));
  assert.ok(over > z(".ink-live-layer"));
  assert.ok(over > z(".ink-canvas-dock"));
  assert.ok(over < z(".ink-canvas-dock[data-wet-above]"));
});

test("the seam is drawn in the faint border colour", () => {
  assert.match(rule(".ink-page-break"), /border-top: 1px dashed var\(--border\);/);
});

test("the live sheet's committed strokes sit under the wet canvas, not over it", () => {
  // Over it, the strokes' SVG overlaps an accelerated canvas and is lifted to
  // a GPU layer of its own. Ties with the figures and the seam go by DOM order,
  // in which the strokes come last.
  const live = z(".ink-page-live .ink-strokes-static");
  assert.ok(live < z(".ink-canvas-dock"));
  assert.ok(live >= z(".ink-figures"));
  assert.ok(live >= z(".ink-page-break"));
});
