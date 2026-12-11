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

test("on a wide screen the graph card fills the window's height", () => {
  const wide = css.match(/@media \(min-width: 900px\) \{\n  \.graph-below \{ display: contents; \}([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(wide, /\.graph-stage \.graph-wrap \{ height: max\(420px, calc\(100dvh - 176px\)\); \}/);
});

test("the settings toggle is a bordered square, tinted while open", () => {
  // :root:root so it beats the ghost look .wf-icon gets in states.css.
  assert.match(css, /:root:root \.graph-settings-toggle > \.wf-btn \{[^}]*--wf-bd: var\(--wf-line\);[^}]*--wf-bg: var\(--surface\);/);
  assert.match(css, /:root:root \.graph-settings-toggle > \.wf-btn\[aria-pressed="true"\] \{[^}]*--wf-bg: var\(--active-bg\);/);
});

test("the legend's status entries are filled chips in the node colour", () => {
  assert.match(legend, /className="legend-item legend-chip" style=\{\{ background: byKey\[k\] \}\}/);
  assert.match(css, /\.legend-chip \{[^}]*border-radius: var\(--r-pill\);/);
});

test("on a phone the card's bar is Find node, Fit and Filters; chips, depth and legend hide", () => {
  assert.match(screen, /className="graph-find-row"/);
  assert.match(screen, /aria-label="Find node"/);
  assert.match(screen, /onClick=\{\(\) => setFitRequest\(\(n\) => n \+ 1\)\}>\s*Fit\s*<\/Button>/);
  assert.match(screen, /<span className="graph-settings-label">Filters<\/span>/);
  assert.match(css, /\.graph-find-row \{ display: none; \}/);
  const phone = css.match(/@media \(max-width: 599px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(phone, /\.graph-find-row \{ display: flex;[^}]*align-items: center;/);
  assert.match(phone, /\.graph-find-row > \.search-input \{[^}]*margin: 0;/);
  assert.match(phone, /:root:root \.graph-settings-toggle > \.wf-btn \{[^}]*width: auto;/);
  assert.match(phone, /\.graph-stage-bar > \.graph-kind-chips, \.graph-stage-bar > \.graph-depth-select, \.graph-legend-chips, \.graph-head \.search-input \{ display: none; \}/);
  assert.match(phone, /\.graph-settings-label \{ display: inline; \}/);
});

test("Fit re-frames the whole graph even after the user panned", () => {
  const canvasSrc = read("../ui/graph-canvas.tsx");
  assert.match(screen, /fitRequest=\{fitRequest\}/);
  assert.match(canvasSrc, /if \(!fitRequest\) return;\s*autoFitRef\.current = true;\s*autoFit\(400\);/);
});
