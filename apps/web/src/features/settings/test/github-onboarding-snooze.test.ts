import assert from "node:assert/strict";
import { test } from "node:test";

import { SNOOZE_MS, isSnoozed, snoozeUntil } from "../ui/github-onboarding-snooze";

test("Later holds the reauth card for 24 hours", () => {
  assert.equal(SNOOZE_MS, 24 * 60 * 60 * 1000);
  assert.equal(snoozeUntil(1000), 1000 + SNOOZE_MS);
});

test("a snooze is active until its time, then lapses", () => {
  const until = 5000;
  assert.equal(isSnoozed(4999, until), true);
  assert.equal(isSnoozed(5000, until), false);
  assert.equal(isSnoozed(6000, until), false);
});

test("nothing stored means not snoozed", () => {
  assert.equal(isSnoozed(1000, 0), false);
  assert.equal(isSnoozed(1000, undefined), false);
});
