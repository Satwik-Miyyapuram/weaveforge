/**
 * Scrollbar ticks for find matches on pages whose text items are not kept
 * (P3): each page with a match is read once, its tick placed, its items let go.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

import { findMarksOnDemand } from "../find-marks-on-demand";

before(loadTestCore);

const items = [
  { str: "top line", transform: [10, 0, 0, 10, 50, 700], width: 40, height: 10, hasEOL: true },
  { str: "bottom line", transform: [10, 0, 0, 10, 50, 100], width: 55, height: 10 },
];
const matches = [
  { pageIndex: 0, start: 0, end: 3 },
  { pageIndex: 2, start: 9, end: 15 },
  { pageIndex: 2, start: 0, end: 3 },
];

test("ticks match the ones drawn from every page's items, reading each page with a match once", async () => {
  const reads: number[] = [];
  const marks = await findMarksOnDemand(matches, 4, {
    height: () => 800,
    read: async (n) => {
      reads.push(n);
      return items;
    },
    isCancelled: () => false,
  });
  const everyPage = typedCore().findMarks(
    matches,
    4,
    Array.from({ length: 4 }, (_, i) => ({ pageIndex: i, items, height: 800 })),
  );
  assert.deepEqual(marks, everyPage);
  assert.deepEqual(reads, [1, 3]);
});

test("a page that will not load puts its ticks at the top of the page", async () => {
  const marks = await findMarksOnDemand([{ pageIndex: 1, start: 0, end: 3 }], 4, {
    height: () => 800,
    read: async () => {
      throw new Error("gone");
    },
    isCancelled: () => false,
  });
  assert.deepEqual(marks, [{ index: 0, fraction: 0.25 }]);
});

test("a search replaced while pages load gives no ticks", async () => {
  let cancelled = false;
  const marks = await findMarksOnDemand(matches, 4, {
    height: () => 800,
    read: async () => {
      cancelled = true;
      return items;
    },
    isCancelled: () => cancelled,
  });
  assert.equal(marks, null);
});

test("no matches, no reads", async () => {
  const marks = await findMarksOnDemand([], 4, {
    height: () => 800,
    read: async () => assert.fail("read"),
    isCancelled: () => false,
  });
  assert.deepEqual(marks, []);
});
