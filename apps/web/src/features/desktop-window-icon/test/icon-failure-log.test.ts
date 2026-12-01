/**
 * Leaving the page aborts the emblem fetch: that failure is not a broken
 * icon, so it is not logged. A failure while the page is live still is.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { logUnlessStopped } from "../index";

test("an icon failure is logged while the page is live", () => {
  const logged: unknown[] = [];
  logUnlessStopped(() => false, (error) => logged.push(error))(new TypeError("Failed to fetch"));
  assert.equal(logged.length, 1);
});

test("an icon failure after the page is left is dropped", () => {
  const logged: unknown[] = [];
  logUnlessStopped(() => true, (error) => logged.push(error))(new TypeError("Failed to fetch"));
  assert.deepEqual(logged, []);
});
