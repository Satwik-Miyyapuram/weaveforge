/** The access pill on a /shared card: a relay grant names its own permission; an org share says comment or view. */
import assert from "node:assert/strict";
import test from "node:test";

import { sharedAccessLabel } from "@/features/sharing/ui/shared-item-routes";

test("a relay grant shows its own permission", () => {
  assert.equal(sharedAccessLabel(false, "edit"), "Can edit");
  assert.equal(sharedAccessLabel(false, "comment"), "Can comment");
  assert.equal(sharedAccessLabel(false, "view"), "Can view");
});

test("an org share says comment or view", () => {
  assert.equal(sharedAccessLabel(true), "Can comment");
  assert.equal(sharedAccessLabel(false), "Can view");
});
