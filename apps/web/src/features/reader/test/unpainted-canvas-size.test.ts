/**
 * A page the reader has not painted holds no bitmap. Pages 4-6 of an 11-page
 * paper sat at the default 300x150 canvas each before their first paint
 * (0.9.8 memory plan, B6 rest); the page is now an img with no src until then.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = readFileSync(fileURLToPath(new URL("../ui/pdf-reader/pdf-reader.tsx", import.meta.url)), "utf8");

test("page bitmaps start with no picture", () => {
  assert.match(src, /<img className="pdf-reader-bitmap" alt="" draggable=\{false\} \/>/);
  assert.doesNotMatch(src, /<canvas/);
});
