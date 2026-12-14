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
  return /\.wf-(btn|tool|primary|ghost|danger|sm|icon)(?![\w-])/.test(selector.slice(start));
}

const SIZE_PROP = /(?:^|[;{\s])((?:min-|max-)?(?:height|width|block-size|inline-size)|padding(?:-[a-z]+)*)\s*:/g;

/** `file | selector | property` for every size declaration on a button in `css`. */
export function screenSizing(file: string, css: string): string[] {
  const hits: string[] = [];
  for (const [, sels = "", body = ""] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const props = [...body.matchAll(SIZE_PROP)].map((m) => m[1]!);
    for (const s of splitSelectors(sels)) if (targetsButton(s)) for (const p of props) hits.push(`${file} | ${s} | ${p}`);
  }
  return hits;
}

function sheets(dir: string, all = false): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "test" ? [] : sheets(p, all);
    return f.endsWith(".css") && (all || !SYSTEM_SHEETS.has(f)) ? [p] : [];
  });
}

/** `file | selector | property` for every `!important` min size on a button. */
export function importantMinSize(file: string, css: string): string[] {
  const hits: string[] = [];
  for (const [, sels = "", body = ""] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const props = [...body.matchAll(/(?:^|[;{\s])(min-(?:height|width|block-size|inline-size))\s*:[^;]*!important/g)].map((m) => m[1]!);
    for (const s of splitSelectors(sels)) if (targetsButton(s)) for (const p of props) hits.push(`${file} | ${s} | ${p}`);
  }
  return hits;
}

/**
 * Screen size declarations on a button today, one line per declaration.
 * Remove a line when you fix its rule; never add one. Lines were added only
 * when the scanner itself widened (2026-12-12: look/tone/size/shape classes
 * and one line per property), to record rules that already existed.
 */
const BASELINE: string[] = [
  'styles/editor-workspace.css | .pane-tab-group > :is(.wf-tool, input) | height',
  'styles/editor-workspace.css | .pane-tab-group > :is(.wf-tool, input) | min-width',
  'styles/editor-workspace.css | .pane-tab-group > :is(.wf-tool, input) | padding-block',
  'styles/editor-workspace.css | .pane-tab-group > :is(.wf-tool, input) | padding-inline',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .ink-menu-insert > .wf-tool | width',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .ink-page-pill .wf-tool | height',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .ink-page-pill .wf-tool | width',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .wf-tool | height',
  'styles/editor-workspace.css | :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-palette .wf-tool | width',
  'styles/editor-workspace.css | :root:root .explorer-row .explorer-row-actions > .wf-btn.wf-icon | height',
  'styles/editor-workspace.css | :root:root .explorer-row .explorer-row-actions > .wf-btn.wf-icon | min-height',
  'styles/editor-workspace.css | :root:root .explorer-row .explorer-row-actions > .wf-btn.wf-icon | min-width',
  'styles/editor-workspace.css | :root:root .explorer-row .explorer-row-actions > .wf-btn.wf-icon | padding',
  'styles/editor-workspace.css | :root:root .explorer-row .explorer-row-actions > .wf-btn.wf-icon | width',
  'styles/editor-workspace.css | :root:root .ink-menu-insert > .wf-tool | padding',
  'styles/editor-workspace.css | :root:root .ink-menu-insert > .wf-tool | width',
  'styles/editor-workspace.css | :root:root .ink-page-pill .wf-tool | height',
  'styles/editor-workspace.css | :root:root .ink-page-pill .wf-tool | padding',
  'styles/editor-workspace.css | :root:root .ink-page-pill .wf-tool | width',
  'styles/editor-workspace.css | :root:root .ink-zoom-pill .wf-btn | min-width',
  'styles/editor-workspace.css | :root:root .workspace-toolbar-layout > .wf-tool | padding',
  'styles/editor-workspace.css | :root:root .workspace-toolbar-layout > .wf-tool | width',
  'styles/editor-workspace.css | :root:root:root .ink-bar .ink-zoom-pill .wf-btn | min-width',
  'styles/editor-workspace.css | :root:root:root .ink-bar .ink-zoom-pill .wf-btn | width',
  'styles/editor-workspace.css | :root:root:root .ink-zoom-pill .wf-btn | height',
  'styles/editor-workspace.css | :root:root:root .ink-zoom-pill .wf-btn | min-height',
  'styles/editor-workspace.css | :root:root:root .ink-zoom-pill .wf-btn | padding',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-shell, .record-ink-focus, .pdf-reader).is-focus .ink-bar :is(.ink-page-count, .ink-zoom-pill .wf-btn) | width',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="pages"] .ink-page-pill:not(.ink-zoom-pill) .wf-tool | min-width',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="pages"] .ink-page-pill:not(.ink-zoom-pill) .wf-tool | width',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="zoom"] .ink-zoom-pill .wf-btn | min-width',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="zoom"] .ink-zoom-pill .wf-btn | padding-inline',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="zoom"] .ink-zoom-pill .wf-tool | min-width',
  'styles/editor-workspace.css | :root:root:root :is(.workspace-toolbar, .document-toolbar)[data-fold~="zoom"] .ink-zoom-pill .wf-tool | width',
  'styles/graph.css | :root:root .graph-settings-toggle > .wf-btn.wf-icon | height',
  'styles/graph.css | :root:root .graph-settings-toggle > .wf-btn.wf-icon | min-width',
  'styles/graph.css | :root:root .graph-settings-toggle > .wf-btn.wf-icon | padding',
  'styles/graph.css | :root:root .graph-settings-toggle > .wf-btn.wf-icon | width',
  'styles/loading.css | :root:root :is(.auth-card, .auth-email, .auth-alt) > .wf-btn | width',
  'styles/nav.css | :root:root .desktop-only .proj-switcher .wf-btn | width',
  'styles/nav.css | :root:root .layout:not(.nav-collapsed) .nav-account-row .proj-switcher .wf-btn | width',
  'styles/nav.css | :root:root .layout:not(.nav-collapsed) .nav-account-row > .popover > .wf-btn | height',
  'styles/nav.css | :root:root .layout:not(.nav-collapsed) .nav-account-row > .popover > .wf-btn | width',
  'styles/nav.css | :root:root .nav-account-row .org-switcher .wf-btn | height',
  'styles/nav.css | :root:root .nav-account-row .org-switcher .wf-btn | max-width',
  'styles/nav.css | :root:root .nav-account-row .proj-switcher .wf-btn | height',
  'styles/nav.css | :root:root .nav-account-row .proj-switcher .wf-btn | max-width',
  'styles/rules.css | :root:root .screen-actions .wf-btn.wf-primary:is(.wf-icon, :has(> .add-split-rule)) | height',
  'styles/rules.css | :root:root .screen-actions .wf-btn.wf-primary:is(.wf-icon, :has(> .add-split-rule)) | min-height',
  'styles/rules.css | :root:root .screen-actions .wf-btn.wf-primary:is(.wf-icon, :has(> .add-split-rule)) | min-width',
  'styles/rules.css | :root:root .screen-actions .wf-btn.wf-primary:is(.wf-icon, :has(> .add-split-rule)) | padding',
  'styles/rules.css | :root:root .screen-actions .wf-btn.wf-primary:is(.wf-icon, :has(> .add-split-rule)) | width',
  'styles/rules.css | :root:root .screen-actions .wf-btn:has(> .add-split-rule) | min-width',
  'styles/rules.css | :root:root .screen-actions .wf-btn:has(> .add-split-rule) | padding',
  'styles/rules.css | :root:root .screen-actions .wf-btn:has(> .add-split-rule) | width',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) .wf-btn.wf-icon | min-width',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) .wf-btn.wf-icon | min-width',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) .wf-btn.wf-icon | padding',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) .wf-btn.wf-icon | width',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) .wf-btn.wf-icon | width',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) :is(.wf-btn, .search-input, .wf-select, .wf-seg, .view-switch) | height',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) :is(.wf-btn, .search-input, .wf-select, .wf-seg, .view-switch) | height',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) :is(.wf-btn, .search-input, .wf-select, .wf-seg, .view-switch) | min-height',
  'styles/rules.css | :root:root :is(.screen-actions, .filter-row) :is(.wf-btn, .search-input, .wf-select, .wf-seg, .view-switch) | min-height',
  'styles/settings.css | .ai-mcp-token-control .wf-btn | max-width',
  'styles/settings.css | .ai-mcp-token-control .wf-btn | width',
  'styles/shell.css | .popover > .wf-btn:not(.wf-icon, :has(.popover-caret)) | padding-inline',
  'styles/shell.css | :root:root .brand.mobile-only .proj-switcher .wf-btn | max-width',
  'styles/shell.css | :root:root .brand.mobile-only .proj-switcher .wf-btn | min-width',
  'styles/shell.css | :root:root .org-switcher .wf-btn | width',
  'styles/title-bar.css | :root:root:root .title-bar-window > .wf-btn | height',
  'styles/title-bar.css | :root:root:root .title-bar-window > .wf-btn | min-height',
  'styles/title-bar.css | :root:root:root .title-bar-window > .wf-btn | min-width',
  'styles/title-bar.css | :root:root:root .title-bar-window > .wf-btn | padding',
  'styles/title-bar.css | :root:root:root .title-bar-window > .wf-btn | width',
];

test("the scanner finds a sized button and skips its icon and other selectors", () => {
  assert.deepEqual(splitSelectors(".a :is(.b, .c) .wf-btn, .d"), [".a :is(.b, .c) .wf-btn", ".d"]);
  assert.equal(targetsButton(".bar > .wf-btn.wf-icon"), true);
  assert.equal(targetsButton(".bar :is(.wf-btn, .wf-tool)"), true);
  assert.equal(targetsButton(".bar .wf-btn svg"), false);
  assert.equal(targetsButton(".wf-btn-row"), false);
  assert.equal(targetsButton(".pop > .wf-btn:not(.wf-icon, :has(.caret))"), true);
  assert.equal(targetsButton(".add-form > .wf-primary"), true);
  assert.equal(targetsButton(".bar .wf-sm"), true);
  assert.equal(targetsButton(".bar .wf-primary-note"), false);
  assert.deepEqual(screenSizing("x.css", ".bar .wf-btn { padding: 0 } .bar .wf-btn svg { width: 1px } .bar .wf-btn { color: red }"), ["x.css | .bar .wf-btn | padding"]);
  assert.deepEqual(screenSizing("x.css", ".bar .wf-btn { min-height: 0; width: 1px }"), ["x.css | .bar .wf-btn | min-height", "x.css | .bar .wf-btn | width"]);
  assert.deepEqual(screenSizing("x.css", ".bar .wf-btn { block-size: 0; padding-inline-start: 1px; max-inline-size: 2px }"), ["x.css | .bar .wf-btn | block-size", "x.css | .bar .wf-btn | padding-inline-start", "x.css | .bar .wf-btn | max-inline-size"]);
});

test("no screen sizes a button outside the baseline, and the baseline only shrinks", () => {
  const found = sheets(app).flatMap((f) => screenSizing(path.relative(app, f).replaceAll("\\", "/"), readFileSync(f, "utf8")));
  // Counted, so a second declaration of a baselined property also fails.
  const extra = (a: string[], b: string[]) => { const left = [...b]; return a.filter((h) => { const i = left.indexOf(h); if (i < 0) return true; left.splice(i, 1); return false; }); };
  assert.deepEqual(extra(found, BASELINE), [], "new screen rule sizes a button; use a token or the cell");
  assert.deepEqual(extra(BASELINE, found), [], "baseline line no longer matches; delete it");
});

// The coarse floor is !important. Only a later !important rule could beat it,
// so the floor must be the only one (.agents/ui-buttons.md, "Never do" 8).
test("only the coarse floor sets a button's min size with !important", () => {
  assert.deepEqual(importantMinSize("x.css", ".a .wf-btn { min-height: 0 !important; min-width: 0 } .a .wf-btn svg { min-width: 0 !important }"), ["x.css | .a .wf-btn | min-height"]);
  assert.deepEqual(importantMinSize("x.css", ".a .wf-btn { min-block-size: 0 !important; min-inline-size: 0 !important }"), ["x.css | .a .wf-btn | min-block-size", "x.css | .a .wf-btn | min-inline-size"]);
  const found = sheets(app, true).flatMap((f) => importantMinSize(path.relative(app, f).replaceAll("\\", "/"), readFileSync(f, "utf8")));
  assert.deepEqual(found.sort(), [
    "styles/buttons.css | :root:not([data-desktop]) .wf-btn | min-height",
    "styles/buttons.css | :root:not([data-desktop]) .wf-btn.wf-icon | min-width",
    "styles/buttons.css | :root:not([data-desktop]) .wf-btn.wf-sm | min-height",
    "styles/buttons.css | :root:not([data-desktop]) .wf-tool | min-height",
    "styles/buttons.css | :root:not([data-desktop]) .wf-tool | min-width",
  ]);
});

/**
 * Rule 4: fixed heights on a button that is not a square cell. The cell is read
 * from the last compound with `(…)` arguments removed, so `:not(.wf-icon)`
 * does not count as the icon. A pseudo-element (the busy spinner) is not the
 * button's own box.
 */
export function fixedTextHeights(file: string, css: string): string[] {
  return screenSizing(file, css).filter((h) => {
    if (!/ \| (height|block-size)$/.test(h)) return false;
    let last = h.split(" | ")[1]!;
    while (/\([^()]*\)/.test(last)) last = last.replace(/\([^()]*\)/g, "");
    last = last.split(/[ >+~]+/).pop()!;
    return !/::?(before|after)$/.test(last) && !/\.wf-(icon|tool)(?![\w-])/.test(last);
  });
}

test("fixedTextHeights reads the cell from the compound, not from :not()", () => {
  const css = `:root:root .wf-btn:not(.wf-icon) { height: 30px }
    .wf-btn.wf-icon { height: 32px } .wf-tool { block-size: 32px }
    .wf-btn[aria-busy]::after { height: 1em } .wf-icon .wf-btn { height: 9px }`;
  assert.deepEqual(fixedTextHeights("x.css", css), [
    "x.css | :root:root .wf-btn:not(.wf-icon) | height",
    "x.css | .wf-icon .wf-btn | height",
  ]);
});

// Rule 4: only the square cells set a fixed height, so a bigger font grows a
// text button instead of clipping it. Screen sheets are covered by BASELINE.
test("the system sheets set a fixed height only on .wf-icon and .wf-tool", () => {
  const fixed = [...SYSTEM_SHEETS].flatMap((f) => {
    const css = readFileSync(path.join(app, "styles", f), "utf8");
    return screenSizing(f, css).filter((h) => / \| (height|block-size)$/.test(h));
  });
  assert.ok(fixed.length > 0, "scanner found no square cell heights");
  assert.deepEqual([...SYSTEM_SHEETS].flatMap((f) => fixedTextHeights(f, readFileSync(path.join(app, "styles", f), "utf8"))), []);
});
