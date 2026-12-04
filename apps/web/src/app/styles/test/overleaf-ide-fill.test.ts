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
