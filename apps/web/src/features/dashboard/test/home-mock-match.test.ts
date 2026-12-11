/**
 * The Home screen drifted from mock B: the date line sat 36px under the title in a bigger font, and stat tiles had
 * a narrower padding and a taller heading than the other cards.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/dashboard.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(at, css.indexOf("}", at));
};

test("the date line uses the mock's 14/20 type and sits right under the title", () => {
  const r = rule(".home-subtitle");
  assert.match(r, /font-size:\s*var\(--fs\)/);
  assert.match(r, /line-height:\s*20px/);
  // Pulled up into the head's 24px bottom margin, as the mock nests it there.
  const rules = readFileSync(fileURLToPath(new URL("../../../app/styles/rules.css", import.meta.url)), "utf8");
  assert.match(rules, /:root:root \.screen-head \+ \.home-subtitle \{ margin: -24px 0 24px !important; \}/);
});

test("stat tiles pad like every other card", () => {
  assert.match(rule(".dashboard-card--stat"), /padding:\s*12px 16px;/);
});

test("card headings are the mock's 21px line with no extra gap", () => {
  const r = rule(".dashboard-card-heading");
  assert.match(r, /line-height:\s*21px/);
  assert.match(r, /margin:\s*0;/);
  assert.doesNotMatch(r, /height:\s*32px/);
});

test("Recent log's date is 14px with a 4px gap, and attention buttons pad 12px (the mock's 10px on the scale)", () => {
  assert.match(css, /\.hg-log \{ gap: 4px; font-size: var\(--fs\); \}/);
  assert.match(css, /\.hg-act \{[^}]*padding: 0 var\(--s3\);/);
});

// Mock B: the progress bar is a stat bar (outlined, filled in the theme's chip colour) kept at 8px; buttons use the control radius.
test("the Progress card's bar is an outlined 8px stat bar and attention buttons use the button radius", () => {
  const tsx = readFileSync(fileURLToPath(new URL("../ui/cards/card-renderers.tsx", import.meta.url)), "utf8");
  assert.match(tsx, /className="progress-bar dashboard-stat-bar hg-prog-bar"/);
  assert.match(css, /:root:root:root \.hg-prog-bar\.progress-bar \{ flex: 1; height: 8px; margin: 0; \}/);
  assert.match(css, /\.hg-act \{[^}]*border-radius: var\(--wf-rc\);/);
  // Mock B fills Home's plan bar in the accent, not the plan page's green.
  assert.match(css, /:root:root:root \.hg-prog > \.hg-prog-bar\.progress-bar > span \{ background: var\(--accent\); \}/);
});

// Mock B phone keeps the desk card: 12px 16px padding and a 14px title, in every theme.
test("a phone keeps the card's padding and title size", () => {
  assert.doesNotMatch(css, /\.dashboard-card \{ padding: 8px 12px;/);
  assert.doesNotMatch(css, /\.dashboard-card--stat \{ padding: 8px 12px 12px; \}/);
  assert.doesNotMatch(css, /\.dashboard-card-heading \{ font-size: var\(--fs-micro\); \}/);
});

// Mock B phone: wrapped subtitle chips sit 4px apart in rows, 8px apart in a row.
test("the subtitle wraps with a 4px row gap", () => {
  assert.match(css, /\.home-subtitle \{[^}]*gap: var\(--s1\) var\(--s2\);/);
});
