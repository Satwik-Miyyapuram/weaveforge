/**
 * The explorer's header sits beside the Editor's three rows (toolbar, tabs,
 * crumbs). Its title row was 36px beside a 46px toolbar and its filter 46px
 * beside a 36px tab strip, so no edge lined up across the two sides. And under
 * CRT a tab's name took the pixel font's 1.1rem in the plain font: 17.6px bold
 * beside a 14px tree. Each left row now ends where its right row ends, and a
 * tab's name is the tree's size.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../../../app/styles/editor-workspace.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, selector);
  return css.slice(at, css.indexOf("}", at));
};
const px = (selector: string, prop: string) => {
  const value = new RegExp(String.raw`\n\s*${prop}:\s*(\d+)px`).exec(rule(selector))?.[1];
  assert.ok(value, `${selector} ${prop}`);
  return Number(value);
};

const value = (selector: string, prop: string) => {
  const found = new RegExp(String.raw`\n\s*${prop}:\s*([^;]+);`).exec(rule(selector))?.[1];
  assert.ok(found, `${selector} ${prop}`);
  return found;
};

test("the explorer's title row is the toolbar's height", () => {
  // Both take the bar height token, so a button size that changes it moves both rows.
  assert.equal(value(".explorer-head", "height"), value(".workspace-toolbar", "min-height"));
});

test("the filter row is the tab strip's height, its box the crumb buttons' 28px", () => {
  assert.equal(px(".explorer-search", "height"), px(".pane-tabs", "height"));
  assert.match(rule(".explorer-search"), /padding:\s*0 8px;/);
  assert.equal(px(":root:root .explorer-filter", "height"), 28);
  // Every input's min-height is --control-lg (36px), which outranks a height.
  assert.equal(px(":root:root .explorer-filter", "min-height"), 28);
  assert.match(rule(":root:root .explorer-filter"), /padding-block:\s*0/);
});

test("a tab's name is the tree's size, whatever the theme's button font", () => {
  assert.match(rule(".explorer-row"), /font-size:\s*var\(--fs\)/);
  assert.match(rule(":root:root .pane-tab-slot > .wf-tab"), /font-size:\s*var\(--fs\)/);
});
