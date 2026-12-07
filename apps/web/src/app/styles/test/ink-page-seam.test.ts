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

test("the seam is drawn in the faint border colour", () => {
  assert.match(rule(".ink-page-break"), /border-top: 1px dashed var\(--border\);/);
});
