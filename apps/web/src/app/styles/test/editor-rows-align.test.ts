/**
 * The explorer's header and filter rows line up with the editor's toolbar and
 * tab strip. On a coarse pointer the toolbar's 44px buttons made it 52px plus
 * its border while the explorer head stayed 46px, so every row beside it sat
 * 6.7px off. Both now take their height from one token.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../editor-workspace.css", import.meta.url)), "utf8");
const rule = (sel: string) => new RegExp(`\n${sel.replace(/[.*]/g, "\$&")} \{([^}]*)\}`).exec(css)?.[1] ?? "";

test("the explorer head and the toolbar share one height token", () => {
  assert.match(rule(".explorer-head"), /height: var\(--ws-bar-h\);/);
  assert.match(rule(".workspace-toolbar"), /min-height: var\(--ws-bar-h\);/);
});

test("the token is 46px, and on a coarse pointer room for 44px buttons and the border", () => {
  assert.match(css, /:root \{ --ws-bar-h: 46px; \}/);
  assert.match(css, /@media \(pointer: coarse\) \{\s*:root:not\(\[data-desktop\]\) \{ --ws-bar-h: 53px; \}/);
});

test("beside the explorer, the sidebar's chip sits centred in the explorer head's row", () => {
  // Elsewhere the 56px chip lines up with the 56px page title; the workspace has
  // no title, so its row is the explorer head's, and the chip shrinks to fit it.
  const desktop = css.slice(css.indexOf("@media (min-width: 900px) {\n  :root:root .layout:has(.workspace-shell)"));
  assert.match(desktop, /:root:root \.layout:has\(\.workspace-shell\) \.nav \{ padding-top: 0; \}/);
  assert.match(desktop, /:root:root \.layout:has\(\.workspace-shell\) \.nav \.nav-head \{ min-height: 0; height: var\(--ws-bar-h\); \}/);
  assert.match(desktop, /:root:root \.layout:has\(\.workspace-shell\) \.nav \.nav-head > \.wf-nav \{ min-height: 0; height: calc\(var\(--ws-bar-h\) - var\(--s2\)\); padding-block: 0; \}/);
});
