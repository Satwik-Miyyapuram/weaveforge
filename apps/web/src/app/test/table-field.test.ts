/**
 * Tables and forms share one look (design D15): sticky heads, icon sorting,
 * labelled empty headers, one control height, no unstyled tables or UA fieldsets.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const git = read("../styles/git.css");
const forms = read("../styles/forms.css");
const tokens = read("../../components/local-api-tokens.tsx");
/** Mock B: compare is a grid of ticked runs, not a table; its own checks are below. */
const compare = read("../../features/experiments/ui/compare-runs.tsx");
const papers = read("../../features/papers/ui/papers-table.tsx");
const lists = read("../../features/reading-lists/ui/extraction-table.tsx");

test("every data table is the shared Table, with an empty row", () => {
  for (const [name, src] of [["papers", papers], ["tokens", tokens], ["lists", lists]] as const) {
    assert.match(src, /<Table\b[\s\S]*?\sempty="/, `${name} uses <Table empty=…>`);
    assert.doesNotMatch(src, /<table\b/, `${name} writes its own <table>`);
  }
  assert.match(git, /\.cmp-table \.table-empty td\s*\{/);
});

test("table heads stay in view and a keyboard-focused row shows", () => {
  assert.match(git, /\.cmp-table thead th\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0/);
  assert.match(git, /\.cmp-table tbody tr:focus-within td\s*\{/);
});

test("sortable heads use the shared SortHeader, with no text arrows", () => {
  for (const [name, src] of [["papers", papers]] as const) {
    assert.match(src, /<SortHeader\b/, `${name} has its own sort header`);
    assert.doesNotMatch(src, /[▲▼↕]/, `${name} still draws text arrows`);
  }
});

test("no header cell is empty or named only by aria-label", () => {
  for (const [name, src] of [["compare", compare], ["papers", papers], ["tokens", tokens]] as const) {
    assert.doesNotMatch(src, /<th\b[^>]*\/>/, `${name} has an empty <th />`);
  }
});

test("the compare grid sorts with the shared link button and icon arrows", () => {
  assert.match(compare, /<Button\b[^>]*variant="link"[\s\S]*?aria-sort=/);
  assert.match(compare, /<ArrowDownIcon \/> : <ArrowUpIcon \/>/);
  assert.doesNotMatch(compare, /[▲▼↕]/);
});

test("the compare table shows status words, not raw keys", () => {
  assert.match(compare, /statusLabel\(e\.status\)/);
  assert.doesNotMatch(compare, /<td>\{e\.status\}<\/td>/);
});

test("the tokens page uses the styled table and no UA fieldset (E19, E20)", () => {
  assert.doesNotMatch(tokens, /data-table/);
  assert.match(tokens, /<Table\b/);
  assert.doesNotMatch(tokens, /<fieldset/);
  assert.match(tokens, /role="group"/);
});

test("inputs and selects share the button height (DA-73)", () => {
  assert.match(forms, /input:not\(\[type="checkbox"\][^{]*\),\s*\.wf-select\s*\{[^}]*min-height:\s*var\(--control-lg\)/);
  assert.match(forms, /@media \(pointer: coarse\)\s*\{[^@]*:root:not\(\[data-desktop\]\) \.wf-select\s*\{[^}]*min-height:\s*var\(--touch-min\)/);
});
