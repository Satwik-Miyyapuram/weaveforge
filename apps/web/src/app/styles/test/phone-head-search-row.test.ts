/** Mock B phone head: title and ⋯ share the first row; the search takes the whole row under them. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../rules.css", import.meta.url)), "utf8");
const phone = css.slice(css.indexOf("@media (max-width: 599px) {"));

test("a phone head with a search wraps, and its actions join the title row", () => {
  assert.match(phone, /\.screen-head \.head-row:has\(> \.screen-actions > \.search-input\) \{[^}]*flex-wrap: wrap/);
  assert.match(phone, /\.screen-head \.screen-actions:has\(> \.search-input\) \{[^}]*display: contents/);
});

test("the search drops to its own full row; words buttons go after it, icons stay by the title", () => {
  assert.match(phone, /\.screen-actions:has\(> \.search-input\) > \.search-input \{[^}]*order: 1;[^}]*flex: 1 1 100%/);
  assert.match(phone, /\.screen-actions:has\(> \.search-input\) > :not\(\.wf-icon, \.search-input, \.popover:has\(> \.wf-icon\)\) \{[^}]*order: 2/);
});

test("a ⋯ menu keeps its own width at the row's end, not a share of it", () => {
  assert.match(phone, /\.screen-actions > \.popover:has\(> \.wf-icon\) \{[^}]*flex: 0 0 auto/);
});
