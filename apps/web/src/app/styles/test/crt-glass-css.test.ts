/**
 * The CRT scanlines and vignette lie over the whole app, as one fixed,
 * pointer-transparent overlay below the toasts. In 0.9.8 they were moved to the
 * body's background to save a GPU layer, but then the surfaces covered them and
 * the user wanted them everywhere again. In 0.9.13 the overlay became a small
 * canvas the GPU stretches (crt-glass-canvas.tsx), which drops its raster tiles.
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

const SHOWN = ':root[data-theme="crt"]:not([data-scanlines="off"])';
const OVERLAY = `${SHOWN} .crt-glass`;

test("CRT scanlines and vignette are a fixed canvas over the whole app", () => {
  assert.match(rule(".crt-glass"), /display:\s*none/);
  const overlay = rule(OVERLAY);
  assert.match(overlay, /display:\s*block/);
  assert.match(overlay, /position:\s*fixed/);
  assert.match(overlay, /inset:\s*0/);
  assert.match(overlay, /width:\s*100vw/);
  assert.match(overlay, /height:\s*100vh/);
  assert.match(overlay, /pointer-events:\s*none/);
  assert.match(overlay, /z-index:\s*calc\(var\(--z-toast\) - 1\)/);
});

test("no gradient overlay is left to raster a window of tiles", () => {
  assert.doesNotMatch(css, /body::after/);
});

test("the body keeps no scanline background under the overlay", () => {
  assert.doesNotMatch(css, /data-theme="crt"\]:not\(\[data-scanlines="off"\]\) body\s*\{/);
});

const STRIP = `${SHOWN} .crt-glass-strip`;
const UNDERLAY = `${SHOWN} .ink-canvas-dock::before`;

test("with an ink canvas mounted the glass goes on around it, not off", () => {
  assert.match(rule(':root[data-theme="crt"] body:has(.ink-canvas) .crt-glass'), /display:\s*none/);
  assert.match(rule(".crt-glass-strip"), /display:\s*none/);
  const strip = rule(STRIP);
  assert.match(strip, /display:\s*block/);
  assert.match(strip, /position:\s*fixed/);
  assert.match(strip, /pointer-events:\s*none/);
  assert.match(strip, /z-index:\s*calc\(var\(--z-toast\) - 1\)/);
  assert.match(strip, /repeating-linear-gradient\(/);
  assert.match(strip, /radial-gradient\(/);
  assert.match(strip, /background-size:\s*100vw 100vh/);
});

test("the canvas gets the lines underneath it, never over it", () => {
  const underlay = rule(UNDERLAY);
  assert.match(underlay, /z-index:\s*-1/);
  assert.match(underlay, /pointer-events:\s*none/);
  assert.match(underlay, /width:\s*var\(--ink-view-width/);
  assert.match(underlay, /height:\s*var\(--ink-view-height/);
  assert.match(underlay, /repeating-linear-gradient\(/);
});

test("more contrast, reduced motion and print drop all the glass", () => {
  const rules = css.split("@media (prefers-contrast: more), (prefers-reduced-motion: reduce), print")[1] ?? "";
  const hide = rules.slice(0, rules.indexOf("}") + 1);
  // The same selectors that show the glass, or the hide loses on specificity.
  assert.match(hide, /^\s*\{\s*([^{]+)\{\s*display:\s*none;?\s*\}$/);
  const selectors = hide.slice(hide.indexOf("{") + 1, hide.lastIndexOf("{")).split(",").map((s) => s.trim());
  assert.deepEqual(selectors, [OVERLAY, STRIP, UNDERLAY]);
});
