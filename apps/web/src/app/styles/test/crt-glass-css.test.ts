/**
 * The CRT scanlines and vignette lie over the whole app, as one fixed,
 * pointer-transparent overlay below the toasts. In 0.9.8 they were moved to the
 * body's background to save a GPU layer, but then the surfaces covered them and
 * the user wanted them everywhere again.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(path.join(styles, "brutal.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  for (const block of css.split("}")) {
    const open = block.indexOf("{");
    if (open < 0) continue;
    if (block.slice(0, open).trim() === selector) return block.slice(open + 1);
  }
  assert.fail(`no rule for ${selector}`);
}

const OVERLAY = ':root[data-theme="crt"]:not([data-scanlines="off"]) body::after';

test("CRT scanlines and vignette are a fixed overlay over the whole app", () => {
  const overlay = rule(OVERLAY);
  assert.match(overlay, /position:\s*fixed/);
  assert.match(overlay, /inset:\s*0/);
  assert.match(overlay, /pointer-events:\s*none/);
  assert.match(overlay, /z-index:\s*calc\(var\(--z-toast\) - 1\)/);
  assert.match(overlay, /repeating-linear-gradient\(/);
  assert.match(overlay, /radial-gradient\(/);
});

test("the body keeps no scanline background under the overlay", () => {
  assert.doesNotMatch(css, /data-theme="crt"\]:not\(\[data-scanlines="off"\]\) body\s*\{/);
});

test("more contrast, reduced motion and print drop the overlay", () => {
  for (const media of ["(prefers-contrast: more)", "(prefers-reduced-motion: reduce)", "print"]) {
    const rules = css.split(`@media ${media}`)[1] ?? "";
    assert.match(rules, /^\s*\{\s*:root\[data-theme="crt"\] body::after\s*\{\s*display:\s*none/, media);
  }
});
