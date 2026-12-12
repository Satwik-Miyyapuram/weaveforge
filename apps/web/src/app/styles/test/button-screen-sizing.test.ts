/**
 * Button sizes live in the cells (states.css), the tokens (base.css) and the
 * coarse floor (buttons.css), never on a screen (.agents/ui-buttons.md,
 * "Never do" 2-4). The rules that already size a button on a screen are the
 * BASELINE below: it may only shrink. A new screen rule that sets a button's
 * height, width or padding fails here; fix the token or the cell instead.
 * The 44px coarse floor is !important, so none of these can shrink a target
 * under a finger.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYSTEM_SHEETS = new Set(["states.css", "buttons.css", "base.css"]);

/** Splits a selector list at top-level commas only (not inside `:is(…)`). */
export function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  return [...out, cur].map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);
}

/** True when the selector's last compound is a button cell. */
export function targetsButton(selector: string): boolean {
  let depth = 0, start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (depth === 0 && /[ >+~]/.test(ch)) start = i + 1;
  }
  return /\.wf-(btn|tool)(?![\w-])/.test(selector.slice(start));
}

const SIZE_PROP = /(?:^|[;{\s])((?:min-|max-)?(?:height|width)|padding(?:-[a-z]+)?)\s*:/g;

/** `file | selector` for every rule in `css` that sizes a button. */
export function screenSizing(file: string, css: string): string[] {
  const hits: string[] = [];
  for (const [, sels = "", body = ""] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (![...body.matchAll(SIZE_PROP)].length) continue;
    for (const s of splitSelectors(sels)) if (targetsButton(s)) hits.push(`${file} | ${s}`);
  }
  return hits;
}

function sheets(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "test" ? [] : sheets(p);
    return f.endsWith(".css") && !SYSTEM_SHEETS.has(f) ? [p] : [];
  });
}

/** Screen rules that size a button today. Remove a line when you fix its rule; never add one. */
const BASELINE: string[] = [
  'styles/editor-workspace.css | .pane-tab-group > :is(.wf-tool, input)',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .ink-menu-insert > .wf-tool',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .ink-page-pill .wf-tool',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .wf-tool',
  'styles/editor-workspace.css | :root:root .explorer-row .explorer-row-actions > .wf-btn.wf-icon',
  'styles/editor-workspace.css | :root:root .ink-menu-insert > .wf-tool',
  'styles/editor-workspace.css | :root:root .ink-page-pill .wf-tool',
  'styles/editor-workspace.css | :root:root .ink-zoom-pill .wf-btn',
  'styles/editor-workspace.css | :root:root .workspace-toolbar-layout > .wf-tool',
  'styles/editor-workspace.css | :root:root:root .ink-bar .ink-zoom-pill .wf-btn',
  'styles/editor-workspace.css | :root:root:root .ink-zoom-pill .wf-btn',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-bar :is(.ink-page-count, .ink-zoom-pill .wf-btn)',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="pages"] .ink-page-pill:not(.ink-zoom-pill) .wf-tool',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="zoom"] .ink-zoom-pill .wf-btn',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="zoom"] .ink-zoom-pill .wf-tool',
  'styles/graph.css | :root:root .graph-settings-toggle > .wf-btn.wf-icon',
  'styles/loading.css | :root:root :is(.auth-card, .auth-email, .auth-alt) > .wf-btn',
  'styles/nav.css | :root:root .desktop-only .proj-switcher .wf-btn',
  'styles/nav.css | :root:root .layout:not(.nav-collapsed) .nav-account-row .proj-switcher .wf-btn',
  'styles/nav.css | :root:root .layout:not(.nav-collapsed) .nav-account-row > .popover > .wf-btn',
  'styles/nav.css | :root:root .nav-account-row .org-switcher .wf-btn',
  'styles/nav.css | :root:root .nav-account-row .proj-switcher .wf-btn',
  'styles/rules.css | :root:root .screen-actions .wf-btn.wf-primary:is(.wf-icon, :has(> .add-split-rule))',
  'styles/rules.css | :root:root .screen-actions .wf-btn:has(> .add-split-rule)',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) .wf-btn.wf-icon',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) :is(.wf-btn, .search-input, .wf-select, .wf-seg, .view-switch)',
  'styles/settings.css | .ai-mcp-token-control .wf-btn',
  'styles/shell.css | .popover > .wf-btn:not(.wf-icon, :has(.popover-caret))',
  'styles/shell.css | :root:root .brand.mobile-only .proj-switcher .wf-btn',
  'styles/shell.css | :root:root .org-switcher .wf-btn',
  'styles/title-bar.css | :root:root:root .title-bar-window > .wf-btn',
];

test("the scanner finds a sized button and skips its icon and other selectors", () => {
  assert.deepEqual(splitSelectors(".a :is(.b, .c) .wf-btn, .d"), [".a :is(.b, .c) .wf-btn", ".d"]);
  assert.equal(targetsButton(".bar > .wf-btn.wf-icon"), true);
  assert.equal(targetsButton(".bar :is(.wf-btn, .wf-tool)"), true);
  assert.equal(targetsButton(".bar .wf-btn svg"), false);
  assert.equal(targetsButton(".wf-btn-row"), false);
  assert.equal(targetsButton(".pop > .wf-btn:not(.wf-icon, :has(.caret))"), true);
  assert.deepEqual(screenSizing("x.css", ".bar .wf-btn { padding: 0 } .bar .wf-btn svg { width: 1px } .bar .wf-btn { color: red }"), ["x.css | .bar .wf-btn"]);
  assert.deepEqual(screenSizing("x.css", ".bar .wf-btn { min-height: 0 }"), ["x.css | .bar .wf-btn"]);
});

test("no screen sizes a button outside the baseline, and the baseline only shrinks", () => {
  const found = sheets(app).flatMap((f) => screenSizing(path.relative(app, f).replaceAll("\\", "/"), readFileSync(f, "utf8")));
  assert.deepEqual(found.filter((h) => !BASELINE.includes(h)), [], "new screen rule sizes a button; use a token or the cell");
  assert.deepEqual(BASELINE.filter((h) => !found.includes(h)), [], "baseline line no longer matches; delete it");
});
