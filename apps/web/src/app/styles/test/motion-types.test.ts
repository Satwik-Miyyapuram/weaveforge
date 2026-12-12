/**
 * Every control moves by one of five motion types, written down in states.css:
 * raise (buttons, clickable cards and tiles), ghost (clear until pointed at,
 * then a raise), flat (rows, tabs, tools, nav links: a tint, no movement), link
 * (an underline) and static (a card that is not clickable does not move).
 * Themes change only the token values, never which type a control has.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const raw = (f: string) => readFileSync(path.join(styles, f), "utf8");
const read = (f: string) => raw(f).replace(/\/\*[\s\S]*?\*\//g, "");
const states = read("states.css");

/** Every rule as [selector, body], comments removed, @media bodies included. */
function rules(css: string): [string, string][] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, s = "", b = ""]) => [s.trim().replace(/^@media[^{]*/, "").trim(), b]);
}
function block(css: string, selector: RegExp): string {
  return rules(css).find(([s]) => selector.test(s))?.[1] ?? "";
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();

test("states.css names the five motion types", () => {
  const head = raw("states.css").match(/\/\* -+ Motion types -+([\s\S]*?)\*\//)?.[1] ?? "";
  for (const type of ["raise", "ghost", "flat", "link", "static"]) assert.match(head, new RegExp(`\\b${type}\\b`), type);
});

test("raise: a clickable card or tile lifts on the button tokens and sinks into its shadow", () => {
  const hover = block(states, /^:root:root :is\(\.entity-card, \.paper-card\)\[role="presentation"\].*:hover/);
  assert.match(states, /\.hg-tile/, "the Continue tile is a raise");
  assert.equal(decl(hover, "translate"), "var(--wf-lift-x) var(--wf-lift)");
  assert.equal(decl(hover, "box-shadow"), "var(--wf-sh-card-up)");
  const press = block(states, /^:root:root :is\(\.entity-card, \.paper-card\)\[role="presentation"\].*:active/);
  assert.equal(decl(press, "translate"), "var(--wf-press-card-x) var(--wf-press-card)", "a card sinks its own depth");
  assert.equal(decl(press, "box-shadow"), "var(--wf-sh-flat)");
});

test("no stylesheet moves a clickable card off the tokens, or drops its hover shadow", () => {
  const files = readdirSync(styles).filter((f) => f.endsWith(".css") && f !== "motion.css");
  const bad: string[] = [];
  for (const f of files) {
    for (const [sel, body] of rules(read(f))) {
      if (!/(entity-card|paper-card|hg-tile)[^,]*:(hover|active)/.test(sel) || /section-item|--nested/.test(sel)) continue;
      for (const [, prop = "", val = ""] of body.matchAll(/(transform|translate)\s*:\s*([^;]+)/g)) {
        if (!/^(none|0|0 0|var\(--wf-[\w-]+\) var\(--wf-[\w-]+\))$/.test(val.trim())) bad.push(`${f}: ${sel} { ${prop}: ${val.trim()} }`);
      }
      if (/:hover/.test(sel) && decl(body, "box-shadow") === "none") bad.push(`${f}: ${sel} { box-shadow: none }`);
    }
  }
  assert.deepEqual(bad, []);
});

test("flat: rows, tabs, tools and nav links tint on hover and press and never move", () => {
  for (const kind of ["wf-tool", "wf-tab", "wf-nav", "wf-row", "wf-item"]) {
    const own = rules(states).filter(([s]) => s.includes(`.${kind}`) && !/wf-btn/.test(s));
    const hover = own.find(([s]) => /:hover/.test(s))?.[1] ?? "";
    assert.match(decl(hover, "background-color") ?? "", /var\(--wf-hover\)/, `${kind} hover`);
    for (const [s, b] of own) assert.ok(!/(^|[;\s])(translate|transform)\s*:/.test(b), `${kind} moves: ${s}`);
  }
  const stat = block(read("dashboard.css"), /^\.dashboard-stat-link:hover/);
  assert.equal(decl(stat, "background-color"), "var(--wf-hover)", "a stat card's link is a flat hover");
});

test("link: a card head's text link underlines on hover", () => {
  assert.equal(decl(block(read("dashboard.css"), /home-row-action:hover/), "text-decoration"), "underline");
});

test("the card's raised shadow is a token, from the theme's card-up shadow or the button's", () => {
  assert.equal(decl(block(states, /^:root$/), "--wf-sh-card-up"), "var(--sh-card-up, var(--wf-sh-up))");
});

test("static: with reactive motion on, a card you cannot open does not tilt, lift or grow its shadow", () => {
  const hover = block(states, /^:root:root\[data-motion="reactive"\] :is\(\.entity-card, \.paper-card, \.dashboard-card, \.artifact-card\):not\(.*\):hover$/);
  assert.equal(decl(hover, "transform"), "none");
  assert.equal(decl(hover, "translate"), "0");
  assert.equal(decl(hover, "--sh-card"), "inherit", "CRT grows the card shadow on hover; a static card keeps its own");
});

test("flat: the icon view switch deepens its tint on press, like every other flat control", () => {
  const press = block(read("rules.css"), /^:root:root \.view-switch--icons \.wf-tab.*:active/);
  assert.match(decl(press, "background") ?? "", /var\(--accent\)/);
});
