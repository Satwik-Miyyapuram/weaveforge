/**
 * Selection's page geometry keeps its text items only while the page is
 * painted (P3). A page let go keeps its size; a highlight made from a
 * selection on it reads the items again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PageTextGeometry } from "@weaveforge/wasm";

import { geometryWithItems, releaseGeometryItems } from "../page-geometry-items";

const item = { str: "word", transform: [10, 0, 0, 10, 72, 700], width: 20, height: 10 };
const geometry = (items = [item]): PageTextGeometry => ({
  pageIndex: 4,
  pageWidth: 612,
  pageHeight: 792,
  items,
  contentHash: "h",
});

test("letting a page go keeps its size and drops its items", () => {
  const geometries = new Map([[5, geometry()]]);
  releaseGeometryItems(geometries, 5);
  assert.deepEqual(geometries.get(5), { ...geometry([]) });
  // A page never measured stays unmeasured.
  releaseGeometryItems(geometries, 9);
  assert.equal(geometries.has(9), false);
});

test("a held page's items are used as they are", async () => {
  let reads = 0;
  const held = geometry();
  const out = await geometryWithItems(held, async () => {
    reads++;
    return [];
  });
  assert.equal(out, held);
  assert.equal(reads, 0);
});

test("a let-go page's items are read again for the highlight", async () => {
  const out = await geometryWithItems(geometry([]), async () => [item]);
  assert.deepEqual(out, geometry());
});

test("a page whose items cannot be read again gives back the bare geometry", async () => {
  const bare = geometry([]);
  const out = await geometryWithItems(bare, async () => {
    throw new Error("gone");
  });
  assert.equal(out, bare);
});
