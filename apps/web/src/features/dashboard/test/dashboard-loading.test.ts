/**
 * While the dashboard's stats load, it shows one compact loader, not every card
 * as a full-size empty frame with a tiny spinner in its middle. The cards stay
 * mounted (their layout settles underneath) but take no room until data lands.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const grid = read("../ui/dashboard-grid.tsx");
const body = read("../ui/cards/dashboard-card-body.tsx");
const css = read("../../../app/styles/dashboard.css");

test("a loading dashboard shows one loader and hides the card frames", () => {
  assert.match(grid, /showSkeleton \? " dashboard-grid-wrap--loading" : ""/);
  assert.equal((grid.match(/<ScreenLoader /g) ?? []).length, 1);
  assert.match(grid, /\{showSkeleton && <ScreenLoader /);
  const at = css.indexOf(".dashboard-grid-wrap--loading .react-grid-layout {");
  assert.ok(at >= 0);
  const rule = css.slice(at, css.indexOf("}", at));
  assert.match(rule, /visibility:\s*hidden/);
  assert.match(rule, /height:\s*0 !important/);
});

test("no card draws its own spinner", () => {
  assert.doesNotMatch(body, /DashboardCardSkeleton/);
});
