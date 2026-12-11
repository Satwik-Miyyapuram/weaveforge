/** Mock B's phone Filters sheet: "Any list" / "Any tag" placeholders, and a "Layout" label beside the layout switch. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const row = read("../filter-row.tsx");
const papers = read("../../features/papers/ui/papers-list.tsx");
const css = read("../../app/styles/papers.css");

test("a facet may name its own empty choice, else it reads Any <label>", () => {
  assert.match(row, /anyLabel\?: string;/);
  assert.match(row, /allLabel=\{f\.anyLabel \?\? `Any \$\{f\.label\.toLowerCase\(\)\}`\}/);
  assert.match(papers, /label: "Lists",[\s\S]*?anyLabel: "Any list"/);
  assert.match(papers, /label: "Tags",[\s\S]*?anyLabel: "Any tag"/);
});

test("the layout switch sits under a Layout label that only the sheet shows", () => {
  assert.match(papers, /<div className="filter-sheet-extra is-inline">\s*<span className="filter-sheet-label">Layout<\/span>\s*<ViewSwitch/);
  assert.match(css, /\.filter-sheet-extra \{ display: contents; \}/);
  assert.match(css, /\.filter-sheet-extra > \.filter-sheet-label \{ display: none; \}/);
  assert.match(css, /\.filter-sheet-fields \.filter-sheet-extra\.is-inline \{[^}]*display: flex;[^}]*justify-content: space-between/);
  assert.match(css, /\.filter-sheet-fields \.filter-sheet-extra > \.filter-sheet-label \{ display: block; \}/);
});
