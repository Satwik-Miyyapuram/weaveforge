/**
 * The window chrome (sidebar list, title bar) must not cost composited layers it
 * does not need: the reader's budget is six painting layers (.agents/ui-layers.md).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file: string) => readFileSync(path.join(app, file), "utf8");
/** The rule whose selector starts a line (after `indent`). */
const rule = (css: string, selector: string, indent = "") => {
  const at = css.indexOf(`\n${indent}${selector} {`);
  assert.ok(at >= 0, `${selector} rule exists`);
  return css.slice(at, css.indexOf("}", at));
};

test("the sidebar list contains overscroll only while it overflows, so a list that fits gets no scroller layer", () => {
  const nav = read("styles/nav.css");
  assert.doesNotMatch(rule(nav, ".nav-links", "  "), /overscroll-behavior/);
  assert.match(nav, /\.nav-links-wrap:has\(> \.overlay-scrollbar-nav\) \.nav-links \{ overscroll-behavior: contain; \}/);
  // The thumb is the wrap's direct child and renders only on overflow.
  assert.match(read("tabbar.tsx"), /<\/div>\s*<OverlayScrollbar scrollRef=\{navScrollRef\} className="overlay-scrollbar-nav" \/>\s*<\/div>/);
  assert.match(read("../components/overlay-scrollbar.tsx"), /if \(!hasOverflow\) \{\s*return null;/);
});

test("the title bar stays fixed except on the reader at sizes where the page under it cannot scroll", () => {
  const css = read("styles/title-bar.css");
  assert.match(rule(css, ".title-bar"), /position: fixed;/);
  assert.equal(css.match(/\.title-bar \{[^}]*position: absolute/g)?.length, 1);
  assert.match(css, /@media \(min-width: 900px\) and \(min-height: 420px\) \{\s*html:has\(\.reader-screen\) \.title-bar \{ position: absolute; \}\s*\}/);
  assert.match(read("../features/reader/ui/reader-screen.tsx"), /className=\{`screen reader-screen/);
});
