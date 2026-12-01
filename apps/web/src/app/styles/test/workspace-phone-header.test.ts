/**
 * Below 900px the workspace shell subtracts a 48px phone header (plus its 8px
 * margins) from the window height. The header's buttons are 46px in light,
 * 48px in brutal and 50px in CRT, so a header sized by its content pushed the
 * page 2px past the window in CRT. The header on the workspace route is pinned
 * to the 48px the shell assumes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const strip = (f: string) => readFileSync(path.join(styles, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every body of rules with exactly this selector, media blocks included. */
function rule(css: string, selector: string): string {
  const bodies: string[] = [];
  for (const [, sel = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (sel.trim() === selector) bodies.push(body);
  }
  return bodies.join(" ");
}

test("the workspace shell subtracts a 48px header and its 8px margins below 900px", () => {
  assert.match(rule(strip("editor-workspace.css"), ".workspace-shell"), /calc\(100dvh - var\(--titlebar-h\) - 64px\)/);
});

test("the workspace phone header is 48px tall in every theme", () => {
  const body = rule(strip("shell.css"), ".layout.editor-route .brand.mobile-only");
  assert.match(body, /margin-top: 8px/);
  // Border-box (base.css), so the notch padding (safe-area-inset-top) is added on top.
  assert.match(body, /height: calc\(48px \+ env\(safe-area-inset-top, 0px\)\)/);
});
