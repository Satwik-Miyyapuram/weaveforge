import assert from "node:assert/strict";
import { test } from "node:test";
import { pdfOverlayPages } from "../ui/pdf-reader/pdf-reader";
import { releaseRetainedPageItems } from "../ui/pdf-reader/use-pdf-rendering";
import type { TextItemGeometry } from "../ui/pdf-reader/types";

test("pdfOverlayPages includes visible penPages plus +-2 around current page, clamped to document bounds", () => {
  assert.deepEqual(
    [...pdfOverlayPages(new Set([1, 2]), 1, 200)].sort((a, b) => a - b),
    [1, 2, 3],
  );
  assert.deepEqual(
    [...pdfOverlayPages(new Set([50]), 50, 200)].sort((a, b) => a - b),
    [48, 49, 50, 51, 52],
  );
  // Zoomed-out viewport showing pages 10..15 keeps all visible pages as well as current +-2.
  assert.deepEqual(
    [...pdfOverlayPages(new Set([10, 11, 12, 13, 14, 15]), 12, 200)].sort((a, b) => a - b),
    [10, 11, 12, 13, 14, 15],
  );
  // End of document does not exceed numPages.
  assert.deepEqual(
    [...pdfOverlayPages(new Set([199, 200]), 200, 200)].sort((a, b) => a - b),
    [198, 199, 200],
  );
  // Empty document yields empty set.
  assert.equal(pdfOverlayPages(new Set(), 1, 0).size, 0);
});

test("releaseRetainedPageItems empties per-page arrays in place without replacing the Map identity", () => {
  const item = (str: string): TextItemGeometry => ({
    str,
    transform: [10, 0, 0, 10, 72, 700],
    width: 40,
    height: 10,
  });
  const p1 = [item("Intro"), item("citation [1]")];
  const p2 = [item("References"), item("[1] Smith 2024")];
  const map = new Map<number, TextItemGeometry[]>([
    [1, p1],
    [2, p2],
  ]);

  releaseRetainedPageItems(map);

  // Map keys remain intact (so memoized downstream inputs are not invalidated),
  // while the TextItemGeometry[] arrays themselves are emptied for GC.
  assert.equal(map.size, 2);
  assert.equal(map.get(1), p1);
  assert.equal(map.get(2), p2);
  assert.equal(p1.length, 0);
  assert.equal(p2.length, 0);
});
