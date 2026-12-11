/** Mock B Graph: a chip row and Depth in the card, a sliders toggle at its right, settings inline, legend chips inside. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const screen = read("../ui/graph-screen.tsx");
const legend = read("../ui/graph-legend.tsx");
const css = read("../../../app/styles/graph.css");

test("the head counts items, not papers, and searches with Find node", () => {
  assert.match(screen, /"item" : "items"/);
  assert.match(screen, /label: "Find node"/);
});

test("the card's bar has Papers, Notes, Tags, Local, All and a Depth select", () => {
  for (const name of ["Papers", "Notes", "Tags", "Local", "All"]) {
    assert.match(screen, new RegExp(`<Chip\\b[^\\n]*>\\s*${name}\\s*</Chip>`), name);
  }
  assert.match(screen, /<Select\b[^<]*aria-label="Depth"/);
});

test("settings open from a sliders toggle at the bar's right; Focus moved to ⋯", () => {
  assert.match(screen, /<SlidersIcon \/>/);
  assert.match(screen, /aria-pressed=\{drawerOpen\}/);
  assert.match(screen, /id: "focus"/);
  assert.doesNotMatch(screen, /graph-focus-btn/);
  assert.match(css, /\.graph-stage-bar > \.graph-settings-toggle \{[^}]*margin-left: auto/);
});

test("on a wide screen the settings are a card inside the graph, with no backdrop", () => {
  assert.match(css, /\.graph-body > \.graph-below \.graph-settings-drawer \{[^}]*position: absolute/);
  assert.match(css, /\.graph-body > \.graph-below \.graph-drawer-backdrop \{ display: none; \}/);
});

test("the legend is a row of chips inside the card", () => {
  assert.match(legend, /export function GraphLegendChips/);
  assert.match(screen, /<GraphLegendChips settings=\{settings\} \/>/);
  assert.match(css, /\.graph-legend-chips \{[^}]*position: absolute/);
});

test("on a phone the picked item opens as a sheet over the graph, above the tab bar", () => {
  const phone = css.match(/@media \(max-width: 599px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(phone, /\.graph-below \.graph-side-panel \{[^}]*position: fixed;[^}]*bottom: var\(--nav-clear\);/);
  assert.match(phone, /\.graph-below \.graph-side-panel \{[^}]*max-height: 45dvh;[^}]*overflow-y: auto;/);
});
