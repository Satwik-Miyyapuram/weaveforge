/** On a phone the filter row folds into a search box and a "Filters" button that opens a sheet (mock B). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";

import { FilterRow, FilterSheetBody, type FilterFacet } from "../filter-row";

const css = readFileSync(fileURLToPath(new URL("../../app/styles/papers.css", import.meta.url)), "utf8");

const facet = (id: string, label: string, values: string[]): FilterFacet => ({
  id,
  label,
  values,
  onChange: () => {},
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ],
});
const FACETS = [facet("fstatus", "Status", ["a"]), facet("ftags", "Tags", ["a", "b"]), facet("fnone", "Lists", [])];
const search = { value: "", onChange: () => {}, label: "Search papers" };

test("the row carries a phone search and a Filters button counting the active values", () => {
  const html = renderToStaticMarkup(<FilterRow label="Filter papers" facets={FACETS} search={search} />);
  assert.match(html, /<div class="filter-phone">/);
  assert.match(html, /class="filter-phone"><input class="search-input" type="search"[^>]*placeholder="Search papers"/);
  assert.match(html, /aria-haspopup="dialog"[^>]*><svg[^]*?<\/svg>Filters · 3<\/button>/);
});

test("lead goes before the facets on the row and at the top of the sheet", () => {
  const row = renderToStaticMarkup(<FilterRow label="Filter" facets={FACETS} lead={<span id="lead">sort</span>} />);
  assert.ok(row.indexOf('id="lead"') >= 0 && row.indexOf('id="lead"') < row.indexOf("Filter by status"), row);
  const sheet = renderToStaticMarkup(
    <FilterSheetBody facets={FACETS} resultsLabel="Done" onClose={() => {}} lead={<span id="lead">sort</span>} />,
  );
  assert.ok(sheet.indexOf('id="lead"') >= 0 && sheet.indexOf('id="lead"') < sheet.indexOf("Status"), sheet);
});

test("with nothing picked the button reads just Filters", () => {
  const none = [facet("fstatus", "Status", [])];
  assert.match(renderToStaticMarkup(<FilterRow label="Filter" facets={none} />), />Filters<\/button>/);
});

test("the sheet lists each facet under its label, then the extras, then Reset and the results button", () => {
  const html = renderToStaticMarkup(
    <FilterSheetBody facets={FACETS} resultsLabel="Show 12 papers" onClose={() => {}}>
      <span id="extra">sort</span>
    </FilterSheetBody>,
  );
  const order = ["Status", "Tags", 'id="extra"', ">Reset<", ">Show 12 papers<"].map((s) => html.indexOf(s));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1]!)), html);
  assert.match(html, /<label class="filter-sheet-label" for="fstatus-sheet">Status<\/label>/);
});

test("a phone hides the desktop controls and the header search, and shows the phone pair", () => {
  const phone = css.slice(css.indexOf("@media (max-width: 899px)"));
  assert.match(css, /\.filter-phone \{ display: none; \}/);
  assert.match(phone, /\.filter-row:has\(> \.filter-phone\) > :not\(\.filter-phone\) \{ display: none; \}/);
  assert.match(phone, /\.filter-phone \{ display: flex;/);
  assert.match(phone, /\.screen-head:has\(~ \.filter-row \.filter-phone \.search-input\) \.screen-actions \.search-input \{ display: none; \}/);
});
