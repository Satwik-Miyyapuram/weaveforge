/** `#tag` completion: prefix matches only, case-insensitive, at most twenty. */
import assert from "node:assert/strict";
import test from "node:test";
import { matchTags } from "../markdown-tag-match";

test("a tag matches by its start, not anywhere inside it", () => {
  assert.deepEqual(matchTags(["research", "archive", "reading"], "re"), ["research", "reading"]);
  assert.deepEqual(matchTags(["research"], "earch"), []);
});

test("the prefix match ignores case", () => {
  assert.deepEqual(matchTags(["Research"], "RE"), ["Research"]);
});

test("an empty query lists tags in order, capped at twenty", () => {
  const many = Array.from({ length: 30 }, (_, i) => `t${i}`);
  const out = matchTags(many, "");
  assert.equal(out.length, 20);
  assert.equal(out[0], "t0");
});
