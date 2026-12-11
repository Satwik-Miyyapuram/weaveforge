/**
 * Mock B splits Lists on a phone into two views: the list of lists, and one
 * list opened on its own page with a "‹ Lists" back link and the list's name
 * as the big title. The wide screen keeps both panes side by side.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const css = read("../styles/lists.css");
const tsx = read("../../features/reading-lists/ui/lists-screen.tsx");
const phone = css.slice(css.indexOf("@media (max-width: 599px)"));

test("picking a list opens it on its own view, with a back link and its name as the phone title", () => {
  assert.match(tsx, /is-detail/);
  assert.match(tsx, /className="lists-phone-back"[\s\S]*?Lists/);
  assert.match(tsx, /phoneTitle=\{detailOpen \? selectedNode\?\.list\.name/);
});

test("the back link shows on phones only", () => {
  assert.match(css, /\.lists-phone-back \{[^}]*display:\s*none/);
  assert.ok(css.includes("@media (max-width: 599px)"), "phone block exists");
  assert.match(phone, /\.lists-screen\.is-detail \.lists-phone-back \{[^}]*display:\s*inline-flex/);
});

// Mock B (new-lists-phone): the rail, with the picked list in its card below; opening a list hides the rail.
test("a phone stacks the picked list under the rail, and an opened list hides the rail", () => {
  assert.doesNotMatch(css, /\.list-tree-panel \{[^}]*display:\s*none/);
  assert.match(phone, /\.lists-screen\.is-detail :is\([^)]*\.lists-rail[^)]*\) \{[^}]*display:\s*none/);
});
