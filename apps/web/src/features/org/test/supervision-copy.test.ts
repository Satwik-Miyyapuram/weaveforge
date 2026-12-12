/** Supervision copy points only at settings that exist: Organization shows only with the org capability. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { noStudentsBody } from "../ui/supervision-copy";

test("with organizations, the empty state points at Settings → Organization", () => {
  assert.match(noStudentsBody(true), /Settings → Organization/);
});

test("without organizations, the empty state names no Organization tab: it does not exist", () => {
  const body = noStudentsBody(false);
  assert.doesNotMatch(body, /Organization/);
  assert.match(body, /invite code/);
});
