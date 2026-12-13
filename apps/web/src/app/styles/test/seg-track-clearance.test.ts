/**
 * A segmented track keeps its options clear of its edge. The ink themes ring the
 * track with an inset border as thick as --wf-bw (3px on CRT); with only the
 * standard 3px padding the picked option sat on that ring. The icon view switch
 * is the same track as the graph's Papers/Notes/Tags group, not a bordered box
 * of its own. State chips are labels, not table columns: tabular figures gave
 * "1 read" a gap before its 1.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(path.join(styles, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function block(css: string, selector: RegExp): string {
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selector.test(sel.trim())) return body;
  }
  return "";
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
const INK = String.raw`^:root:root:is\(\[data-theme="brutal"\], \[data-theme="brutal-dark"\], \[data-theme="crt"\]\)`;

test("on ink themes the track pads past its ring, and its options shrink to fit", () => {
  const states = read("states.css");
  const track = block(states, new RegExp(INK + String.raw` \.wf-seg$`));
  assert.equal(decl(track, "padding"), "calc(var(--wf-bw) + 3px)");
  assert.equal(decl(track, "border-radius"), "calc(var(--wf-rc) + var(--wf-bw) + 3px)");
  const option = block(states, new RegExp(INK + String.raw` \.wf-seg > button$`));
  assert.equal(decl(option, "height"), "calc(var(--wf-h) - 2 * var(--wf-bw) - 6px)");
});

test("the icon view switch draws no track of its own", () => {
  const rules = read("rules.css");
  const sw = block(rules, /^:root:root \.view-switch--icons$/);
  assert.ok(sw, "rule found");
  for (const prop of ["padding", "border", "border-radius", "background", "gap"]) {
    assert.equal(decl(sw, prop), undefined, `${prop} comes from .wf-seg`);
  }
  const tab = block(rules, /^:root:root \.view-switch--icons \.wf-tab$/);
  assert.equal(decl(tab, "border-radius"), "var(--wf-rc)");
});

test("state chips and the count beside them use proportional figures", () => {
  const rules = read("rules.css");
  assert.equal(decl(block(rules, /^\.state-chip$/), "font-variant-numeric"), undefined);
  assert.equal(decl(block(rules, /^\.head-chips > span:first-child:not\(\.state-chip\)$/), "font-variant-numeric"), undefined);
});

test("a tab in a segmented track draws no underline under its fill", () => {
  assert.match(read("states.css"), /:root:root \.wf-seg > \.wf-tab::after \{ content: none; \}/);
});

test("the ink milestone tick turns with `rotate`, which the base check also uses", () => {
  // transform: rotate(-45deg) on top of the base rotate: 45deg cancelled out and drew an L.
  const tick = block(read("brutal.css"), /\.milestone-item \.wf-check:checked::after$/);
  assert.equal(decl(tick, "rotate"), "-45deg");
  assert.equal(decl(tick, "transform"), undefined);
});
