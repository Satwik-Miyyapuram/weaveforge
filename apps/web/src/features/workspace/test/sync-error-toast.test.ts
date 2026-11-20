import assert from "node:assert/strict";
import { test } from "node:test";

import { errorToastFor } from "../application/sync-error-toast";

test("a toast names each new distinct failure once", () => {
  assert.deepEqual(errorToastFor(null, { kind: "error", message: "a", retryAt: 1 }), { last: "a", toast: "Git sync failed: a" });
  assert.deepEqual(errorToastFor("a", { kind: "error", message: "a", retryAt: 2 }), { last: "a", toast: null });
  assert.deepEqual(errorToastFor("a", { kind: "error", message: "b", retryAt: 3 }), { last: "b", toast: "Git sync failed: b" });
});

test("a good state forgets the last failure, so the same failure again is news", () => {
  assert.deepEqual(errorToastFor("b", { kind: "idle", syncedAt: 4, pulled: false }), { last: null, toast: null });
  assert.deepEqual(errorToastFor(null, { kind: "syncing" }), { last: null, toast: null });
  assert.deepEqual(errorToastFor(null, { kind: "offline" }), { last: null, toast: null });
});
