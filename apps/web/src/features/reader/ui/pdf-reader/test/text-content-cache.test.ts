/**
 * One page's text content is asked for by the extraction pass, the link
 * measure, the text layer and the locus match. Each ask is a round trip to the
 * pdf.js worker, so a few recent pages are kept per document.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { pageTextContent, TEXT_CONTENT_PAGES } from "../text-content-cache";

function fakeDoc() {
  const calls: number[] = [];
  let fail = false;
  return {
    calls,
    failNext: () => (fail = true),
    getPage: async (n: number) => ({
      getTextContent: async () => {
        calls.push(n);
        if (fail) {
          fail = false;
          throw new Error("worker gone");
        }
        return { items: [n] };
      },
    }),
  };
}

test("the same page twice asks the worker once", async () => {
  const doc = fakeDoc();
  const [a, b] = await Promise.all([pageTextContent(doc, 3), pageTextContent(doc, 3)]);
  assert.equal(a, b);
  assert.deepEqual(doc.calls, [3]);
});

test("each document keeps its own pages", async () => {
  const one = fakeDoc();
  const two = fakeDoc();
  await pageTextContent(one, 1);
  await pageTextContent(two, 1);
  assert.deepEqual(one.calls, [1]);
  assert.deepEqual(two.calls, [1]);
});

test("only the most recent pages are kept", async () => {
  const doc = fakeDoc();
  for (let n = 1; n <= TEXT_CONTENT_PAGES + 1; n++) await pageTextContent(doc, n);
  await pageTextContent(doc, TEXT_CONTENT_PAGES + 1);
  await pageTextContent(doc, 1);
  // Page 1 was the oldest, so it was dropped and is fetched again.
  assert.equal(doc.calls.filter((n) => n === 1).length, 2);
  assert.equal(doc.calls.filter((n) => n === TEXT_CONTENT_PAGES + 1).length, 1);
});

test("a recently used page stays when an older one is dropped", async () => {
  const doc = fakeDoc();
  for (let n = 1; n <= TEXT_CONTENT_PAGES; n++) await pageTextContent(doc, n);
  await pageTextContent(doc, 1);
  await pageTextContent(doc, TEXT_CONTENT_PAGES + 1);
  await pageTextContent(doc, 1);
  assert.equal(doc.calls.filter((n) => n === 1).length, 1);
});

test("a failed fetch is not kept", async () => {
  const doc = fakeDoc();
  doc.failNext();
  await assert.rejects(pageTextContent(doc, 2));
  assert.deepEqual(await pageTextContent(doc, 2), { items: [2] });
  assert.deepEqual(doc.calls, [2, 2]);
});
