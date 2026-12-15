/**
 * Every scroller uses the overlay bar base.css defines. In Chromium, setting
 * `scrollbar-width` (other than `none`) or `scrollbar-color` on an element drops
 * its `::-webkit-scrollbar` pill and paints the grey native bar with arrows, as
 * the graph drawer's tabs did. Only base.css's Firefox-gated rules may set them.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const styles = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const NATIVE_BAR = /scrollbar-width\s*:\s*(?!none)[a-z]+|scrollbar-color\s*:/;

test("no stylesheet but base.css opts a scroller into the native bar", () => {
  const offenders = readdirSync(styles)
    .filter((f) => f.endsWith(".css") && f !== "base.css")
    .filter((f) => NATIVE_BAR.test(readFileSync(path.join(styles, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")));
  assert.deepEqual(offenders, []);
});
