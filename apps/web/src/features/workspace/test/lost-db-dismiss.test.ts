import assert from "node:assert/strict";
import { test } from "node:test";

import { dismissedFor, isDismissedFor } from "../application/lost-db-dismiss";

test("dismissing the notice keeps it hidden for that app version", () => {
  const dismissed = dismissedFor("0.9.6");
  assert.equal(isDismissedFor(dismissed, "0.9.6"), true);
});

test("a later version shows the notice again", () => {
  const dismissed = dismissedFor("0.9.5");
  assert.equal(isDismissedFor(dismissed, "0.9.6"), false);
});

test("nothing dismissed means the notice shows, and an unknown version is remembered as one", () => {
  assert.equal(isDismissedFor(null, "0.9.6"), false);
  assert.equal(isDismissedFor(dismissedFor(null), null), true);
  assert.equal(isDismissedFor(dismissedFor(null), "0.9.6"), false);
});
