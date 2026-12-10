/**
 * 0.9.12 Home: the route shows the new list Home, and a stats snapshot saved
 * before log entries carried a body still renders (it fell over in Markdown).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const home = read("../ui/home-screen.tsx");
const index = read("../index.ts");

test("the dashboard route renders the list Home", () => {
  assert.match(index, /HomeScreen as DashboardScreen/);
});

test("a recent-log entry with no body falls back to its preview", () => {
  assert.match(home, /\{e\.body \?\? e\.preview\}/);
  assert.doesNotMatch(home, /\{e\.body\}/);
});
