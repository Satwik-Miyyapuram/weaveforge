/**
 * The settled blob cache is bounded by bytes, least recently used out first
 * (0.9.6 perf L1). It held every figure and image fetched in a session for the
 * life of the tab.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { BLOB_CACHE_BUDGET_BYTES, clearBlobFetchCache, fetchBlobsCached } from "@/lib/cache/parts-1";

const quarter = Math.floor(BLOB_CACHE_BUDGET_BYTES / 4);

function counter() {
  const calls: string[] = [];
  const fetchOne = async (path: string) => {
    calls.push(path);
    return new Blob([new Uint8Array(quarter)]);
  };
  return { calls, fetchOne };
}

beforeEach(() => clearBlobFetchCache());

test("blobs past the byte budget evict the oldest", async () => {
  const { calls, fetchOne } = counter();
  for (const p of ["a", "b", "c", "d", "e"]) await fetchBlobsCached("figs", [p], fetchOne);
  assert.equal(calls.length, 5);
  await fetchBlobsCached("figs", ["e", "d", "c", "b"], fetchOne);
  assert.equal(calls.length, 5, "the four newest are still cached");
  await fetchBlobsCached("figs", ["a"], fetchOne);
  assert.equal(calls.length, 6, "the oldest was evicted and is fetched again");
});

test("a recently read blob survives eviction", async () => {
  const { calls, fetchOne } = counter();
  for (const p of ["a", "b", "c", "d"]) await fetchBlobsCached("figs", [p], fetchOne);
  await fetchBlobsCached("figs", ["a"], fetchOne); // touch a
  await fetchBlobsCached("figs", ["e"], fetchOne); // evicts b, not a
  assert.equal(calls.length, 5);
  await fetchBlobsCached("figs", ["a"], fetchOne);
  assert.equal(calls.length, 5, "a was kept");
  await fetchBlobsCached("figs", ["b"], fetchOne);
  assert.equal(calls.length, 6, "b was evicted");
});

test("batch fetches count toward the budget too", async () => {
  const { calls, fetchOne } = counter();
  const fetchBatch = async (paths: string[]) => {
    calls.push(...paths);
    return new Map(paths.map((p) => [p, new Blob([new Uint8Array(quarter)])]));
  };
  await fetchBlobsCached("figs", ["a", "b", "c", "d", "e"], fetchOne, fetchBatch);
  assert.equal(calls.length, 5);
  await fetchBlobsCached("figs", ["a"], fetchOne);
  assert.equal(calls.length, 6, "a was evicted by the batch");
});

test("one blob bigger than the budget is returned but not kept", async () => {
  let fetches = 0;
  const big = async () => {
    fetches += 1;
    return new Blob([new Uint8Array(BLOB_CACHE_BUDGET_BYTES + 1)]);
  };
  const first = await fetchBlobsCached("figs", ["huge"], big);
  assert.equal(first.get("huge")?.size, BLOB_CACHE_BUDGET_BYTES + 1);
  await fetchBlobsCached("figs", ["huge"], big);
  assert.equal(fetches, 2);
});
