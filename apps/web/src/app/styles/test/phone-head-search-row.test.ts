/** Mock B phone head: only the title and icon buttons; the search hides, or sits behind a search icon where the mock has one (Log). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const css = read("../rules.css");
const phone = css.slice(css.indexOf("@media (max-width: 899px) {"));
const head = read("../../../components/screen-head.tsx");
const log = read("../../../features/logbook/ui/logbook-screen.tsx");

test("a phone head hides its search box until the search icon opens it", () => {
  assert.match(phone, /\.screen-head:not\(\.is-searching\) \.screen-actions > \.search-input \{ display: none; \}/);
  assert.match(css, /\n:root:root \.screen-search-toggle \{ display: none; \}/);
  assert.match(phone, /\.screen-search-toggle \{ display: inline-flex; \}/);
});

test("an open search drops to its own full row under the title", () => {
  assert.match(phone, /\.screen-head\.is-searching \.head-row:has\(> \.screen-actions > \.search-input\) \{[^}]*flex-wrap: wrap/);
  assert.match(phone, /\.is-searching \.screen-actions:has\(> \.search-input\) > \.search-input \{[^}]*order: 1;[^}]*flex: 1 1 100%/);
});

test("the search icon is opt-in; Log searches from its phone bar instead", () => {
  assert.match(head, /phoneIcon\?: boolean/);
  assert.match(head, /<span className="screen-search-toggle">\s*<IconButton label=\{search\.label\} aria-expanded=\{searchOpen\}/);
  assert.match(head, /aria-expanded=\{searchOpen\}/);
  assert.match(head, /searchOpen && "is-searching"/);
  assert.match(log, /label: "Search log" \}/);
  assert.doesNotMatch(log, /phoneIcon/);
});

test("a ⋯ menu keeps its own width at the row's end, not a share of it", () => {
  assert.match(phone, /\.screen-actions > \.popover:has\(> \.wf-icon\) \{[^}]*flex: 0 0 auto/);
});
