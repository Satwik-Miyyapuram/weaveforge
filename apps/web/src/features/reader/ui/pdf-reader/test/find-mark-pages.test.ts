/**
 * The scrollbar's find ticks were worked out on every render of the reader,
 * with every page's text runs copied into the wasm core each time, even with
 * find closed. Only pages that hold a match change a tick, so only those are
 * handed over, and with no matches nothing is.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { findMarkPages } from "../find-mark-pages";

const items = (page: number) => [{ str: `page ${page}`, transform: [1, 0, 0, 1, 0, 0], width: 1, height: 1 }];
const pageItems = new Map([1, 2, 3, 4].map((p) => [p, items(p)] as const));

test("no matches hands over no pages", () => {
  assert.deepEqual(findMarkPages([], pageItems, () => 800), []);
});

test("only pages holding a match are handed over, once each", () => {
  const matches = [
    { pageIndex: 2, start: 0, end: 1 },
    { pageIndex: 0, start: 0, end: 1 },
    { pageIndex: 2, start: 3, end: 4 },
  ];
  const pages = findMarkPages(matches, pageItems, (page) => page * 100);
  assert.deepEqual(
    pages.map((p) => p.pageIndex),
    [2, 0],
  );
  assert.equal(pages[0]!.items, pageItems.get(3));
  assert.equal(pages[0]!.height, 300);
  assert.equal(pages[1]!.items, pageItems.get(1));
});

test("a matched page without text yet still gets its height", () => {
  const pages = findMarkPages([{ pageIndex: 6, start: 0, end: 1 }], pageItems, () => 800);
  assert.deepEqual(pages, [{ pageIndex: 6, items: undefined, height: 800 }]);
});
