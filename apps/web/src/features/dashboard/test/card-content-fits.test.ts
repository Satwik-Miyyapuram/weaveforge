/**
 * Dashboard cards hide what overflows them, so content taller than the card
 * was cut. The progress tiles now use the mock's "label, x of y, bar, chips"
 * layout, whose chips wrap inside the tile. The Recent log card showed one row per grid
 * row, but a log row is taller than a grid row, so its last row lost 2px.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/dashboard.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(at, css.indexOf("}", at));
};

test("a progress card's chips wrap instead of overflowing the tile", () => {
  assert.match(rule(".hg-chips"), /flex-wrap:\s*wrap/);
});

test("the old pixel-font percentage row is gone from every theme", () => {
  const brutal = readFileSync(fileURLToPath(new URL("../../../app/styles/brutal.css", import.meta.url)), "utf8");
  for (const sheet of [css, brutal]) assert.doesNotMatch(sheet, /dashboard-stat-(row|pct|count|extra)/);
});
