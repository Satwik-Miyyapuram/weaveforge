import { test } from "node:test";
import assert from "node:assert/strict";
import { paperHref } from "../lib/parts";

test("paperHref: a path id with / # space and ? survives the URL round trip", () => {
  const id = "my project/papers/a b#1?.paper.md";
  const href = paperHref(id);
  assert.equal(href.includes("#"), false);
  assert.equal(href.includes(" "), false);
  const query = href.slice(href.indexOf("?") + 1);
  assert.equal(new URLSearchParams(query).get("paper"), id);
  assert.ok(href.startsWith("/papers?paper="));
});

test("paperHref: an old uuid id is unchanged", () => {
  assert.equal(paperHref("3f2c-1"), "/papers?paper=3f2c-1");
});
