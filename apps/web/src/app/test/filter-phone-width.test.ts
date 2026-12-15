/**
 * Mock B: on a phone the search box and Filters span the full width. The
 * generic `.filter-row > :not(.search-input)` rule pins every other child to
 * `flex: none` with `:root:root` weight, so the phone wrapper needs more
 * weight than that to grow.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../styles/papers.css", import.meta.url)), "utf8");

test("the phone search and Filters wrapper grows to the row's width", () => {
  assert.match(css, /:root:root:root \.filter-row > \.filter-phone \{[^}]*flex:\s*1 1 auto !important/);
});

test("the phone search box sits level with Filters", () => {
  assert.match(css, /\.filter-phone \{[^}]*align-items:\s*center/);
  assert.match(css, /\.filter-phone \.search-input \{[^}]*margin:\s*0/);
});
