/**
 * A graph remount hands buildGraphData fresh arrays of the same items; the last
 * build is reused so returning to the graph skips the rebuild (T2).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { lastBuild, reuseLast } from "../ui/reuse-last";

const a = { id: "a" };
const b = { id: "b" };

function counter() {
  let builds = 0;
  const slot = lastBuild<number>();
  const run = (args: readonly unknown[]) => reuseLast(slot, args, () => ++builds);
  return { run, builds: () => builds };
}

test("fresh arrays holding the same items reuse the last build", () => {
  const c = counter();
  const set = new Set(["a"]);
  c.run([[a, b], new Map([["l", set]]), { mode: "x", types: ["cites"] }]);
  const again = c.run([[a, b], new Map([["l", set]]), { mode: "x", types: ["cites"] }]);
  assert.equal(again, 1);
  assert.equal(c.builds(), 1);
});

test("a Map with the same sets by identity reuses the build", () => {
  const c = counter();
  const set = new Set(["a"]);
  c.run([new Map([["l", set]])]);
  c.run([new Map([["l", set]])]);
  assert.equal(c.builds(), 1);
});

test("an added, removed or replaced item rebuilds", () => {
  const c = counter();
  c.run([[a]]);
  c.run([[a, b]]);
  c.run([[b]]);
  c.run([[{ id: "b" }]]);
  assert.equal(c.builds(), 4);
});

test("a changed setting rebuilds", () => {
  const c = counter();
  c.run([[a], { mode: "x", types: ["cites"] }]);
  c.run([[a], { mode: "y", types: ["cites"] }]);
  c.run([[a], { mode: "y", types: ["cites", "uses"] }]);
  c.run([[a], { mode: "y", types: ["cites", "uses"], extra: 1 }]);
  assert.equal(c.builds(), 4);
});

test("settings reloaded as fresh nested objects reuse the build", () => {
  const c = counter();
  const settings = () => ({ mode: "x", colorGroups: [{ id: "g", colors: ["#f00"] }] });
  c.run([[a], settings()]);
  c.run([[a], settings()]);
  assert.equal(c.builds(), 1);
});

test("a changed nested setting rebuilds", () => {
  const c = counter();
  c.run([[a], { colorGroups: [{ id: "g", colors: ["#f00"] }] }]);
  c.run([[a], { colorGroups: [{ id: "g", colors: ["#0f0"] }] }]);
  c.run([[a], { colorGroups: [{ id: "g", colors: ["#0f0"], hidden: true }] }]);
  assert.equal(c.builds(), 3);
});

test("a Map with another key or value rebuilds", () => {
  const c = counter();
  const set = new Set(["a"]);
  c.run([new Map([["l", set]])]);
  c.run([new Map([["m", set]])]);
  c.run([new Map([["m", new Set(["a"])]])]);
  assert.equal(c.builds(), 3);
});

test("a different argument count rebuilds", () => {
  const c = counter();
  c.run([[a]]);
  c.run([[a], [b]]);
  assert.equal(c.builds(), 2);
});
