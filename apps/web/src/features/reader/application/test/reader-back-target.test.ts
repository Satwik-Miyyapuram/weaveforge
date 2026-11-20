import { test } from "node:test";
import assert from "node:assert/strict";

import { safeReaderBackHref } from "../reader-back-target";

test("an in-app path from the origin is honoured", () => {
  assert.equal(safeReaderBackHref("/papers?paper=p1"), "/papers?paper=p1");
  assert.equal(safeReaderBackHref("/notes?page=n2"), "/notes?page=n2");
});

test("no from= param gives null, so the caller falls back", () => {
  assert.equal(safeReaderBackHref(null), null);
  assert.equal(safeReaderBackHref(""), null);
});

test("protocol-relative and absolute URLs are refused", () => {
  assert.equal(safeReaderBackHref("//evil.example/x"), null);
  assert.equal(safeReaderBackHref("https://evil.example/x"), null);
  assert.equal(safeReaderBackHref("javascript:alert(1)"), null);
});

test("backslash tricks that browsers read as // are refused", () => {
  assert.equal(safeReaderBackHref("/\\evil.example"), null);
  assert.equal(safeReaderBackHref("\\\\evil.example"), null);
});

test("relative paths and control characters are refused", () => {
  assert.equal(safeReaderBackHref("papers"), null);
  assert.equal(safeReaderBackHref("/a\nb"), null);
});
