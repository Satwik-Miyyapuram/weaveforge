/** The Experiments header and compare layout follow mock B (design rules §3, §6, §11). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const screen = read("../ui/experiments-screen.tsx");
const compare = read("../ui/experiments-compare.tsx");
const css = read("../../../app/styles/experiments.css");

test("the header counts runs, searches runs and sorts by Updated", () => {
  assert.match(screen, /"run" : "runs"/);
  assert.match(screen, /label: "Search runs"/);
  assert.match(screen, /aria-label="Sort runs"/);
  assert.match(read("../ui/experiment-sort.ts"), /\{ value: "updated", label: "Sort: Updated" \}/);
});

test("Cards is a grid icon; the ticked runs live on the screen so the header can show them", () => {
  assert.match(screen, /\{ value: "list", label: "Cards", icon: <CardsViewIcon \/> \}/);
  assert.match(screen, /compareChips\(/);
  assert.match(screen, /<CompareView experiments=\{visible\} selected=\{ticked\} onToggle=\{toggleTicked\} \/>/);
});

test("compare is a Runs section, then Curves with one shared legend", () => {
  assert.match(compare, /<h2 className="sc-h">Runs <span className="sc-n">tick to plot<\/span><\/h2>/);
  assert.match(compare, /<h2 className="sc-h">\s*Curves <span className="sc-n">/);
  assert.match(compare, /className="cx-legend"/);
  assert.match(compare, /className="cx-pick"/);
});

test("rows grid like the mock; a phone shows one metric at a time", () => {
  assert.match(css, /\.cx-row \{ display: grid;/);
  assert.match(css, /\.cx-row\.is-on \{ background: color-mix\(in srgb, var\(--run\) 14%, var\(--surface\)\);/);
  const phone = css.slice(css.indexOf("@media (max-width: 599px)"));
  assert.match(phone, /\.cx-pick \{ display: block;/);
  assert.match(phone, /\.cx-v\[data-on\] \{ display: block;/);
  assert.match(phone, /\.cx-chart:not\(\[data-on\]\) \{ display: none; \}/);
});

test("compare headers are dark text and run names stay on one line, as in the mock", () => {
  assert.match(css, /\.cx-row\.cx-head \{[^}]*color:\s*var\(--text\)/);
  assert.match(css, /\.cx-row\.cx-head \.wf-link \{[^}]*color:\s*inherit/);
  assert.match(css, /\.cx-run b \{[^}]*white-space:\s*nowrap[^}]*text-overflow:\s*ellipsis/);
});

test("on a phone the metric chips come first, then Curves, then Runs", () => {
  assert.match(compare, /<section className="sc-sec cx-curves">/);
  const phone = css.slice(css.indexOf(".cx-wrap { display: flex"));
  assert.match(phone, /\.cx-pick \{[^}]*order:\s*-2/);
  assert.match(phone, /\.cx-curves \{[^}]*order:\s*-1/);
});

test("the ⋯ menu items carry icons, as Papers' menu does", () => {
  assert.match(screen, /id: "sdk",[\s\S]{0,80}icon: <NavIcon name="sync" \/>/);
  assert.match(screen, /id: "share-all",[\s\S]{0,80}icon: <NavIcon name="share" \/>/);
});
