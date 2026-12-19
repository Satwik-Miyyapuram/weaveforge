/**
 * The graph settings drawer's layout rules. The tab bar scrolls inside the
 * drawer instead of pushing it wider, the dimmed backdrop stops at the title
 * bar, and option buttons fill the drawer's width.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/graph.css", import.meta.url)), "utf8");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  for (const block of css.split("}")) {
    const open = block.indexOf("{");
    if (open < 0) continue;
    const head = block.slice(0, open).replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (head === selector) return block.slice(open + 1);
  }
  assert.fail(`no rule for ${selector}`);
}

test("the tabs sit in two rows of two instead of scrolling", () => {
  assert.doesNotMatch(rule(".graph-drawer-tabs"), /overflow-x:\s*auto/);
  // One class more than the drawer's `.wf-seg { display: flex }` below it, or flex wins and the tabs overlap.
  const grid = rule(":root:root .graph-settings-drawer .wf-seg.graph-drawer-tabs");
  assert.match(grid, /display:\s*grid/);
  assert.match(grid, /grid-template-columns:\s*1fr 1fr/);
});

test("the backdrop leaves the title bar undimmed", () => {
  assert.match(rule(".graph-drawer-backdrop"), /top:\s*var\(--titlebar-h\)/);
});

test("option buttons in the drawer fill its width", () => {
  assert.match(rule(":root:root .graph-settings-drawer .wf-seg"), /display:\s*flex/);
  assert.match(rule(":root:root .graph-settings-drawer .wf-seg > button"), /flex:\s*1/);
});

test("the settings tabs use the shared ViewSwitch", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../ui/graph-settings-drawer.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(source, /<ViewSwitch/);
  assert.match(source, /className="graph-drawer-tabs"/);
  assert.doesNotMatch(source, /role="tablist"/);
});

// Section heads are catalogue folds (states.css), sized like every fold.
test("every label in the drawer uses one size", () => {
  const size = /font-size:\s*([^;]+);/;
  const sizes = [".graph-drawer-label", ".graph-slider-row", ".graph-settings-drawer label.graph-check"]
    .map((s) => size.exec(rule(s))?.[1]?.trim());
  assert.equal(new Set(sizes).size, 1, `sizes differ: ${sizes.join(", ")}`);
});
