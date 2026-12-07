/**
 * An open Overleaf project fills the window below the titlebar: the screen is
 * a flex column of that height and the IDE takes what is left, so a status
 * line above it shrinks the IDE instead of pushing it down and scrolling the page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const css = readFileSync(fileURLToPath(new URL("../markdown.css", import.meta.url)), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `missing rule ${selector}`);
  return css.slice(at, css.indexOf("}", at));
};

test("the screen holding the IDE is a flex column of the window's height", () => {
  const r = rule(".report-overleaf-screen:has(.overleaf-detail--ide)");
  assert.match(r, /display: flex;/);
  assert.match(r, /flex-direction: column;/);
  assert.match(r, /height: calc\(100dvh - var\(--titlebar-h\)\);/);
});

test("the workspace and the IDE take the rest, with no margin to overflow", () => {
  const w = rule(".report-overleaf-screen:has(.overleaf-detail--ide) .overleaf-workspace");
  assert.match(w, /flex: 1;/);
  assert.match(w, /min-height: 0;/);
  assert.match(w, /margin: 0;/);
  const ide = rule(".record.overleaf-detail--ide");
  assert.match(ide, /flex: 1;/);
  assert.doesNotMatch(ide, /100dvh/);
});

// The toolbar bar also wears .ol-ide, and Overleaf's stylesheet gives every
// .ol-ide height and min-height 100%; in the flex column that made the bar as tall as the
// body, pushed the IDE below the fold and scrolled the page (missing lines).
test("the toolbar bar above the IDE keeps its own height", () => {
  const bar = rule(".overleaf-detail--ide .overleaf-detail__body > .workshop-ide__bar");
  assert.match(bar, /flex: none;/);
  assert.match(bar, /height: auto;/);
  assert.match(bar, /min-height: 0;/);
});

// ide.css loads after the app's CSS, so its .ol-ide:not(.modal) (two classes)
// beats any two-class rule of ours; the IDE's own min-height: 0 needs three.
test("the IDE can shrink below Overleaf's min-height: 100%", () => {
  const ide = rule(".overleaf-detail--ide .overleaf-detail__body > .workshop-ide");
  assert.match(ide, /flex: 1;/);
  assert.match(ide, /min-height: 0;/);
});

// Overleaf gives its (usually empty) alert strip a 2px top margin; above an
// IDE of the full height that pushed the IDE 2px past the window and scrolled the page.
test("the alert strip above the IDE adds no margin", () => {
  const alerts = rule(".overleaf-detail--ide .workshop-ide > .global-alerts");
  assert.match(alerts, /margin-top: 0;/);
});
