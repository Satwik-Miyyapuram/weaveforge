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
    assert.match(screen, new RegExp(`<ToggleButton\\b[^\\n]*>\\s*${name}\\s*</ToggleButton>`), name);
  }
  // Mock B: two segmented groups of square tabs, and Local is never greyed out.
  assert.match(screen, /className="graph-kind-chips wf-seg" role="group" aria-label="Show"/);
  assert.match(screen, /className="graph-kind-chips wf-seg" role="group" aria-label="Scope"/);
  assert.doesNotMatch(screen, /disabled=\{!localSeed\}/);
  assert.match(css, /\.graph-stage-bar > \.graph-depth-select \{[^}]*width: 140px;/);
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
  const phone = css.match(/@media \(max-width: 899px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(phone, /\.graph-below \.graph-side-panel \{[^}]*position: fixed;[^}]*bottom: var\(--nav-clear\);/);
  assert.match(phone, /\.graph-below \.graph-side-panel \{[^}]*max-height: 45dvh;[^}]*overflow-y: auto;/);
});

test("on a wide screen the graph card fills the window's height", () => {
  const wide = css.match(/@media \(min-width: 900px\) \{\n  \.graph-below \{ display: contents; \}([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(wide, /\.graph-stage \.graph-wrap \{ height: max\(420px, calc\(100dvh - 176px\)\); \}/);
});

test("the settings toggle is a bordered square, tinted while open", () => {
  // :root:root so it beats the ghost look .wf-icon gets in states.css.
  assert.match(css, /:root:root \.graph-settings-toggle > \.wf-btn\.wf-icon \{[^}]*--wf-bd: var\(--wf-line\);[^}]*--wf-bg: var\(--surface\);/);
  assert.match(css, /:root:root \.graph-settings-toggle > \.wf-btn\.wf-icon\[aria-pressed="true"\] \{[^}]*--wf-bg: var\(--active-bg\);/);
});

test("the legend's status entries are filled chips in the node colour", () => {
  assert.match(legend, /className="legend-item legend-chip" style=\{\{ background: byKey\[k\] \}\}/);
  assert.match(css, /\.legend-chip \{[^}]*border-radius: var\(--r-pill\);/);
});

test("on a phone the card's bar is the chips and the sliders square; search is the head's icon", () => {
  assert.match(screen, /label: "Find node", phoneIcon: true \}/);
  assert.doesNotMatch(screen, /graph-find-row|graph-settings-label/);
  assert.match(screen, /id: "fit",\s*label: "Fit to screen"/);
  const phone = css.match(/@media \(max-width: 899px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(phone, /\.graph-stage-bar > \.graph-depth-select, \.graph-legend-chips \{ display: none; \}/);
  assert.doesNotMatch(phone, /\.graph-kind-chips[^{]*\{ display: none/);
  assert.doesNotMatch(css, /graph-find-row|graph-settings-label/);
});

test("Fit re-frames the whole graph even after the user panned", () => {
  const canvasSrc = read("../ui/graph-canvas.tsx");
  assert.match(screen, /fitRequest=\{fitRequest\}/);
  assert.match(canvasSrc, /if \(!fitRequest\) return;\s*autoFitRef\.current = true;\s*autoFit\(400\);/);
});

test("the legend is a small inset card of 24px chips like the mock", () => {
  assert.match(css, /\.graph-legend-chips \{[^}]*left: 16px; bottom: 16px;[^}]*gap: 8px;[^}]*border-radius: var\(--radius-sm, 8px\);/);
  assert.match(css, /\.legend-chip \{[^}]*height: 24px;[^}]*padding: 0 var\(--s3\);[^}]*font-size: var\(--fs-xs\);/);
});

// Mock B draws notes as rounded squares (rx 3) and keys them with a 12px accent square; reports take the diamond.
test("notes are rounded squares in the canvas and the legend; reports are diamonds", () => {
  const canvasSrc = read("../ui/graph-canvas.tsx");
  assert.match(canvasSrc, /node\.kind === "note"\) \{\s*if \(typeof ctx\.roundRect === "function"\) \{\s*ctx\.roundRect\(x - r, y - r, r \* 2, r \* 2, 3\);/);
  assert.match(canvasSrc, /node\.kind === "report"\) \{\s*ctx\.moveTo\(x, y - r\);/);
  assert.match(legend, /<span className="legend-item legend-key"><NodeSwatch shape="round" colour=\{wide \? undefined : byKey\.note\} \/> Note<\/span>/);
  assert.match(legend, /<NodeSwatch shape="round" colour=\{wide \? undefined : byKey\.note\} \/> note/);
  assert.match(legend, /<NodeSwatch shape="diamond" colour=\{wide \? undefined : byKey\.report\} \/> report/);
  assert.match(css, /\.legend-key \{ gap: var\(--s1\); font-size: var\(--fs-xs\); font-weight: 600; color: var\(--text\); \}/);
  assert.match(read("../ui/graph-colours.ts"), /  note: "--accent",/);
  assert.match(css, /\.legend-key > \.legend-node--round \{ width: 12px; height: 12px; border-radius: var\(--r-sm\); \}/);
});

test("on a phone the graph chips stay on one row", () => {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const phone = plain.slice(plain.indexOf("@media (max-width: 899px)"));
  assert.match(phone, /\.graph-kind-chips \{[^}]*flex-wrap: nowrap;[^}]*flex: none;/);
  assert.match(phone, /\.graph-stage-bar \{[^}]*overflow-x: auto;/);
});

test("the settings toggle is a bordered 40px square that outranks the icon-button reset", () => {
  assert.match(css, /:root:root \.graph-settings-toggle > \.wf-btn\.wf-icon \{[^}]*--wf-bd: var\(--wf-line\)[^}]*width: 40px/);
  assert.match(css, /\.graph-settings-toggle > \.wf-btn\.wf-icon\[aria-pressed="true"\]/);
});
