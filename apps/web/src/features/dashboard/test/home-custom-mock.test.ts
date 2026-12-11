/**
 * Mock B's Customize view (rev-home_custom): Add card is a bordered button,
 * Continue stays on show, and each card keeps its head link (Plan, Log) beside ⋯.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const bar = read("../ui/dashboard-edit-bar.tsx");
const screen = read("../ui/dashboard-screen.tsx");
const grid = read("../ui/dashboard-grid.tsx");

test("Add card is a bordered button, not a ghost", () => {
  assert.doesNotMatch(bar, /variant="ghost" onClick=\{onAdd\}/);
  assert.match(bar, /<Button onClick=\{onAdd\}>/);
});

test("Continue stays while customizing", () => {
  assert.match(screen, /\{showGrid && project && <ContinueCard/);
});

test("a card's head link shows while customizing too", () => {
  assert.match(grid, /\{head\.link && \(/);
  assert.doesNotMatch(grid, /head\.link && !editing/);
});
