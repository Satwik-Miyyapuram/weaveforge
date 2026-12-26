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

test("base.css defines the stacking ladder in strictly ascending order", () => {
  const base = read("styles/base.css");
  const expected = [
    "--z-sticky",
    "--z-nav",
    "--z-fab",
    "--z-sheet",
    "--z-popover",
    "--z-overlay",
    "--z-banner",
    "--z-titlebar",
    "--z-modal",
    "--z-menu",
    "--z-toast",
  ];
  const values = expected.map((token) => {
    const match = base.match(new RegExp(`${token}:\\s*(\\d+)\\s*;`));
    assert.ok(match, `${token} is defined in base.css`);
    return Number(match[1]);
  });
  for (let i = 1; i < values.length; i++) {
    assert.ok(
      values[i]! > values[i - 1]!,
      `expected ${expected[i]} (${values[i]}) > ${expected[i - 1]} (${values[i - 1]})`,
    );
  }
});

test("global fixed overlays, banners, drawers, and context menus use --z-* tokens rather than raw z-index numbers", () => {
  const checkedSelectors: Array<[string, string]> = [
    ["styles/overlays.css", ".session-expired-banner"],
    ["styles/overlays.css", ".release-notice-banner"],
    ["styles/overlays.css", ".session-expired-overlay"],
    ["styles/overlays.css", ".modal-backdrop"],
    ["styles/graph.css", ".graph-settings-drawer"],
    ["styles/graph.css", ".graph-drawer-backdrop"],
    ["styles/graph.css", ".graph-edge-popover"],
    ["styles/reader.css", ".pdf-reader.is-focus"],
    ["styles/reader.css", ".pdf-reader-ref-popover"],
    ["styles/record.css", ".record-ink-focus.is-focus"],
    ["styles/experiments.css", ".image-viewer"],
    ["styles/editor-workspace.css", ".overlay-scrollbar-track.overlay-scrollbar-window"],
    ["styles/title-bar.css", ".title-bar"],
  ];
  for (const [file, sel] of checkedSelectors) {
    const body = rule(read(file), sel);
    assert.match(body, /z-index:\s*(?:var\(--z-|calc\(var\(--z-)/, `${file} ${sel} must use a --z-* token`);
  }
  const ctxMenu = read("../components/context-menu.tsx");
  assert.match(ctxMenu, /zIndex:\s*"var\(--z-menu\)"/);
  assert.doesNotMatch(ctxMenu, /zIndex:\s*1000\b/);
});
