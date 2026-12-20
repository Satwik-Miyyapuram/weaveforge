/**
 * One page's text items are asked for by the extraction pass, the link
 * measure, the text layer and the locus match. Each ask walks the page in
 * PDFium again, so a few recent pages are kept per document.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { pageTextItems, TEXT_CONTENT_PAGES } from "../text-content-cache";

function fakeDoc() {
  const calls: number[] = [];
  let fail = false;
  return {
    calls,
    failNext: () => (fail = true),
    pageTextItems: (pageIndex: number) => {
      calls.push(pageIndex + 1);
      if (fail) {
        fail = false;
        throw new Error("PDFium document is closed");
      }
      return [pageIndex + 1];
    },
  };
}

test("the same page twice reads it once", () => {
  const doc = fakeDoc();
  const a = pageTextItems(doc, 3);
  const b = pageTextItems(doc, 3);
  assert.equal(a, b);
  assert.deepEqual(a, [3]);
  assert.deepEqual(doc.calls, [3]);
});

test("each document keeps its own pages", () => {
  const one = fakeDoc();
  const two = fakeDoc();
  pageTextItems(one, 1);
  pageTextItems(two, 1);
  assert.deepEqual(one.calls, [1]);
  assert.deepEqual(two.calls, [1]);
});

test("only the most recent pages are kept", () => {
  const doc = fakeDoc();
  for (let n = 1; n <= TEXT_CONTENT_PAGES + 1; n++) pageTextItems(doc, n);
  pageTextItems(doc, TEXT_CONTENT_PAGES + 1);
  pageTextItems(doc, 1);
  // Page 1 was the oldest, so it was dropped and is read again.
  assert.equal(doc.calls.filter((n) => n === 1).length, 2);
  assert.equal(doc.calls.filter((n) => n === TEXT_CONTENT_PAGES + 1).length, 1);
});

test("a recently used page stays when an older one is dropped", () => {
  const doc = fakeDoc();
  for (let n = 1; n <= TEXT_CONTENT_PAGES; n++) pageTextItems(doc, n);
  pageTextItems(doc, 1);
  pageTextItems(doc, TEXT_CONTENT_PAGES + 1);
  pageTextItems(doc, 1);
  assert.equal(doc.calls.filter((n) => n === 1).length, 1);
});

test("a read that throws is not kept", () => {
  const doc = fakeDoc();
  doc.failNext();
  assert.throws(() => pageTextItems(doc, 2));
  assert.deepEqual(pageTextItems(doc, 2), [2]);
  assert.deepEqual(doc.calls, [2, 2]);
});
