/**
 * The design-rules layer (rules.css): state chips, one header shape, one
 * control height, an icon-only view switch and the sidebar's 40px links.
 * It loads last so it wins ties with the theme files.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (f: string) => readFileSync(path.join(app, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = read("styles/rules.css");

function block(css: string, selector: RegExp): string {
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.test(sel.trim())) return body;
  }
  return "";
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
const phone = rules.slice(rules.indexOf("@media (max-width: 899px)"));

test("rules.css is the last stylesheet", () => {
  const imports = [...read("styles/index.css").matchAll(/@import "\.\/([\w-]+)\.css"/g)].map((m) => m[1]);
  assert.equal(imports.at(-1), "rules");
});

test("each state names a chip fill, a card tint and dark ink", () => {
  for (const [state, chip] of [["active", "reading"], ["done", "read"], ["attention", "to-read"], ["problem", "danger"]]) {
    const body = block(rules, new RegExp(`^\\[data-state="${state}"\\]$`));
    assert.equal(decl(body, "--state-bg"), `var(--chip-${chip})`, state);
    assert.equal(decl(body, "--state-tint"), `var(--tint-${chip})`, state);
    assert.equal(decl(body, "--state-on"), "#12110f", state);
  }
});

test("a state chip is 24px, a pill, filled by its state", () => {
  const chip = block(rules, /^\.state-chip$/);
  assert.equal(decl(chip, "height"), "24px");
  assert.equal(decl(chip, "font-size"), "var(--fs-xs)");
  assert.equal(decl(chip, "background"), "var(--state-bg, var(--s-neutral-bg))");
  assert.equal(decl(chip, "color"), "var(--state-on, var(--text))");
});

test("the header has no eyebrow and a 32px title on a 56px row", () => {
  assert.match(block(rules, /\.screen-head \.screen-eyebrow$/), /display:\s*none/);
  assert.equal(decl(block(rules, /\.screen-head \.head-row$/), "min-height"), "56px");
  assert.equal(decl(block(rules, /\.screen-head \.screen-title$/), "font-size"), "32px");
});

test("header and filter controls are 40px, 44px on a phone", () => {
  assert.match(block(rules, /\.wf-btn\.wf-icon$/), /width:\s*40px/);
  assert.match(rules, /\.view-switch\) \{ height: 40px !important/);
  assert.match(phone, /\.view-switch\) \{ height: 44px !important/);
});

test("the view switch sits at the end of the filter row, its pick on the accent", () => {
  assert.equal(decl(block(rules, /\.filter-row \.view-switch$/), "margin-left"), "auto");
  const picked = block(rules, /\.view-switch--icons \.wf-tab\[aria-selected="true"\]$/);
  assert.match(decl(picked, "background") ?? "", /^var\(--accent\)/);
});

test("sidebar links are 40px and the current one is accent-soft with no shadow", () => {
  assert.match(block(rules, /\.nav \.nav-links \.wf-nav$/), /height:\s*40px/);
  // Mock B: nav items round 8px in every theme, not the light 10px control radius.
  assert.match(block(rules, /\.nav \.nav-links \.wf-nav$/), /border-radius:\s*var\(--r-nav\)/);
  const current = block(rules, /\.nav \.nav-links \.wf-nav\[aria-current="page"\]$/);
  assert.match(decl(current, "background") ?? "", /var\(--accent-soft\)/);
  assert.match(decl(current, "box-shadow") ?? "", /^none/);
});

test("the phone shows the count line on its own row, the desktop beside the title", () => {
  assert.match(block(rules, /^\.head-chips--phone$/), /display:\s*none/);
  assert.match(phone, /\.head-count--desk \{ display: none/);
  assert.match(phone, /\.head-chips--phone \{ display: flex/);
});

test("the title's count keeps its gap: the chips row's zero margin skips it", () => {
  // "Papers41 papers": `.head-chips { margin: 0 !important }` also hit the count in the <h1>.
  for (const m of rules.matchAll(/([^{}]*\.head-chips[^{}]*)\{([^}]*)\}/g)) {
    if (/margin:\s*0 !important/.test(m[2] ?? "")) assert.match(m[1] ?? "", /:not\(\.head-count\)/, m[1]);
  }
});

// Mock B: the split "Add ▾" button pads 10px on the caret side, 12px on the label side.
test("the split add button pads 12px left, 10px right", () => {
  assert.match(rules, /\.screen-actions \.wf-btn:has\(> \.add-split-rule\) \{[^}]*padding: 0 calc\(var\(--s2\) \+ 2px\) 0 var\(--s3\) !important;/);
});
