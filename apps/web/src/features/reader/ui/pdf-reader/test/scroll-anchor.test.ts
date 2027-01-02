import { test } from "node:test";
import assert from "node:assert/strict";

import { scrollDeltaForAnchor, topPageAnchor } from "../scroll-anchor";

/** A fake scroll host whose pages are given as [dataset.page, top edge] pairs. */
function fakeHost(hostTop: number, pages: Array<{ page: string; top: number }>): HTMLElement {
  const els = pages.map((p) => ({
    dataset: { page: p.page },
    getBoundingClientRect: () => ({ top: p.top }),
  }));
  return {
    getBoundingClientRect: () => ({ top: hostTop }),
    querySelectorAll: () => els,
  } as unknown as HTMLElement;
}

test("topPageAnchor picks the page straddling the top edge with its offset", () => {
  const host = fakeHost(100, [
    { page: "1", top: -400 },
    { page: "2", top: 50 },
    { page: "3", top: 700 },
  ]);
  // Page 2 starts 50px above the host's top edge, so we are 50px into it.
  assert.deepEqual(topPageAnchor(host), { page: 2, offset: 50 });
});

test("topPageAnchor returns null when every page is below the top edge", () => {
  const host = fakeHost(100, [
    { page: "1", top: 120 },
    { page: "2", top: 800 },
  ]);
  assert.equal(topPageAnchor(host), null);
});

test("topPageAnchor returns null for a host with no pages", () => {
  assert.equal(topPageAnchor(fakeHost(100, [])), null);
});

test("topPageAnchor handles single page, exact top alignment, and all pages above viewport", () => {
  assert.deepEqual(topPageAnchor(fakeHost(100, [{ page: "1", top: 100 }])), { page: 1, offset: 0 });
  assert.equal(topPageAnchor(fakeHost(100, [{ page: "1", top: 101 }])), null);
  assert.deepEqual(
    topPageAnchor(
      fakeHost(100, [
        { page: "1", top: -900 },
        { page: "2", top: -300 },
      ]),
    ),
    { page: 2, offset: 400 },
  );
});

test("topPageAnchor uses binary search rather than measuring every page", () => {
  let reads = 0;
  const els = Array.from({ length: 128 }, (_, i) => ({
    dataset: { page: String(i + 1) },
    getBoundingClientRect: () => {
      reads += 1;
      return { top: i * 100 - 5050 };
    },
  }));
  const host = {
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => els,
  } as unknown as HTMLElement;
  assert.deepEqual(topPageAnchor(host), { page: 51, offset: 50 });
  assert.ok(reads <= 10, `expected O(log N) layout reads, got ${reads}`);
});

test("scrollDeltaForAnchor adds the anchor offset to the page's relative top", () => {
  assert.equal(scrollDeltaForAnchor(120, 30), 150);
  assert.equal(scrollDeltaForAnchor(-40, 10), -30);
});
