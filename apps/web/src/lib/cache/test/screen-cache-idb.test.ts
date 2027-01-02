import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { __test, expireAllScreenCaches, getScreenCache, isScreenCacheFresh, MAX_SCREEN_CACHE_ENTRIES, setScreenCache } from "../parts-2";

const { unwrap, ENVELOPE_VERSION, MAX_AGE_MS } = __test;
const NOW = 1_700_000_000_000;

function envelope(over: Record<string, unknown> = {}) {
  return { version: ENVELOPE_VERSION, fetchedAt: NOW - 1000, value: { rows: 3 }, ...over };
}

describe("persisted screen cache staleness", () => {
  it("returns the payload with the time it was fetched", () => {
    assert.deepEqual(unwrap<{ rows: number }>(envelope(), NOW), {
      value: { rows: 3 },
      fetchedAt: NOW - 1000,
    });
  });

  it("misses on an entry written by an older shape", () => {
    assert.equal(unwrap(envelope({ version: ENVELOPE_VERSION - 1 }), NOW), undefined);
    assert.equal(unwrap({ rows: 3 }, NOW), undefined);
    assert.equal(unwrap(undefined, NOW), undefined);
  });

  it("misses past the maximum age", () => {
    assert.notEqual(unwrap(envelope({ fetchedAt: NOW - MAX_AGE_MS + 1 }), NOW), undefined);
    assert.equal(unwrap(envelope({ fetchedAt: NOW - MAX_AGE_MS - 1 }), NOW), undefined);
  });

  it("misses on a timestamp from the future, whose age is unknown", () => {
    assert.equal(unwrap(envelope({ fetchedAt: NOW + 1000 }), NOW), undefined);
  });

  it("keeps the fetch time when a restored payload enters the memory cache", () => {
    setScreenCache("p:screen", { rows: 3 }, Date.now() - 5000);
    assert.equal(isScreenCacheFresh("p:screen", 10_000), true);
    assert.equal(isScreenCacheFresh("p:screen", 1_000), false);
  });

  // E2E sweep: a note save cleared every stored screen, so each next open was a cold load.
  it("expiring keeps every payload but makes it stale", () => {
    setScreenCache("p:expire", { rows: 3 }, Date.now());
    expireAllScreenCaches();
    assert.deepEqual(getScreenCache("p:expire"), { rows: 3 });
    assert.equal(isScreenCacheFresh("p:expire", 10_000), false);
  });

  it("evicts least-recently-used entries past the bounded cap", () => {
    const now = Date.now();
    for (let i = 0; i < MAX_SCREEN_CACHE_ENTRIES; i++) {
      setScreenCache(`lru:${i}`, i, now);
    }
    // Touch lru:0 so lru:1 becomes the oldest.
    assert.equal(getScreenCache("lru:0"), 0);
    setScreenCache(`lru:${MAX_SCREEN_CACHE_ENTRIES}`, MAX_SCREEN_CACHE_ENTRIES, now);
    assert.equal(getScreenCache("lru:0"), 0);
    assert.equal(getScreenCache("lru:1"), undefined);
    assert.equal(getScreenCache(`lru:${MAX_SCREEN_CACHE_ENTRIES}`), MAX_SCREEN_CACHE_ENTRIES);
  });

  it("evicts other-project entries past the cross-project threshold", () => {
    const now = Date.now();
    for (let i = 0; i < 16; i++) {
      setScreenCache(`projA|s${i}`, i, now);
    }
    setScreenCache("projB|papers", "b", now);
    assert.equal(getScreenCache("projB|papers"), "b");
    assert.equal(getScreenCache("projA|s0"), undefined);
  });
});
