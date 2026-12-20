import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemToRect, selectionToAnchor } from "../src/index.js";
import type { PageTextGeometry } from "../src/index.js";
import { initSync } from "../src/index.js";

// Boundary smoke checks; the selection edge cases live in the wf-core reader tests.
const pkgDir = new URL("../pkg/", import.meta.url);
initSync({ module: readFileSync(new URL("wf_wasm_bg.wasm", pkgDir)) });

const page: PageTextGeometry = {
  pageIndex: 2,
  pageWidth: 612,
  pageHeight: 792,
  contentHash: "hash-abc",
  items: [
    { str: "Hello ", transform: [1, 0, 0, 1, 72, 700], width: 40, height: 12 },
    { str: "world", transform: [1, 0, 0, 1, 112, 700], width: 36, height: 12 },
  ],
};

test("selectionToAnchor builds quote, position, rects and contentHash", () => {
  const anchor = selectionToAnchor({ startItemIndex: 1, startOffset: 5, endItemIndex: 0, endOffset: 0 }, page);
  assert.equal(anchor?.contentHash, "hash-abc");
  assert.equal(anchor?.locus?.quote?.exact, "Hello world");
  assert.deepEqual([anchor?.locus?.position?.start, anchor?.locus?.position?.end], [0, 11]);
  assert.deepEqual(anchor?.zoteroPosition, { pageIndex: 2, rects: [[72, 700, 112, 712], [112, 700, 148, 712]] });
  assert.equal(selectionToAnchor({ startItemIndex: 9, startOffset: 0, endItemIndex: 9, endOffset: 1 }, page), null);
});

test("selectionToAnchor clips the first rect to the selected characters", () => {
  // "lo world": the old code emitted the full "Hello " rect, so a mid-word
  // highlight painted the words before it too.
  const rects = selectionToAnchor({ startItemIndex: 0, startOffset: 4, endItemIndex: 1, endOffset: 5 }, page)?.zoteroPosition?.rects;
  assert.ok(rects![0]![0]! > 98 && rects![0]![0]! < 99, `left was ${rects![0]![0]}`);
});

test("itemToRect maps the transform and narrows to a character range", () => {
  const item = { str: "abcd", transform: [1, 0, 0, 1, 100, 500], width: 40, height: 10 };
  assert.deepEqual(itemToRect(item), [100, 500, 140, 510]);
  assert.deepEqual(itemToRect(item, 2, 4), [120, 500, 140, 510]);
  assert.equal(itemToRect(item, 3, 1), null);
  assert.equal(itemToRect({ str: "x", transform: [1], width: 1, height: 1 }), null);
});
