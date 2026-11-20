import assert from "node:assert/strict";
import { test } from "node:test";

import { isPicked, SIDE_LABEL } from "../application/conflict-sides";

test("the two sides are named by where they live, not as this app and the folder", () => {
  assert.equal(SIDE_LABEL.ours, "This device");
  assert.equal(SIDE_LABEL.theirs, "Workspace folder");
  assert.equal(SIDE_LABEL.both, "Both");
});

test("no side is pressed until the person picks it", () => {
  const untouched: Record<string, "ours" | "theirs" | "both"> = {};
  for (const side of ["ours", "theirs", "both"] as const) {
    assert.equal(isPicked(untouched, "title", side), false);
  }
});

test("only the side that was picked for that field or hunk is pressed", () => {
  const picks = { title: "theirs" as const };
  assert.equal(isPicked<string>(picks, "title", "theirs"), true);
  assert.equal(isPicked<string>(picks, "title", "ours"), false);
  assert.equal(isPicked<string>(picks, "body", "theirs"), false);
});
