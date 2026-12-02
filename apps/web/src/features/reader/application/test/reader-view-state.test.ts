import { test } from "node:test";
import assert from "node:assert/strict";

import { clampReaderPage, parseStoredReaderView, readerViewKey } from "../reader-view-state";

test("the stored view key is per paper", () => {
  assert.equal(readerViewKey("p1"), "reader.view.p1");
  assert.notEqual(readerViewKey("p1"), readerViewKey("p2"));
});

test("a saved page is clamped to the paper's page count", () => {
  assert.equal(clampReaderPage(3, 10), 3);
  assert.equal(clampReaderPage(99, 5), 5);
  assert.equal(clampReaderPage(0, 5), 1);
  assert.equal(clampReaderPage(-4, 5), 1);
  assert.equal(clampReaderPage(Number.NaN, 5), 1);
});

test("with no pages known yet the page stays at 1", () => {
  assert.equal(clampReaderPage(7, 0), 1);
  assert.equal(clampReaderPage(7, Number.NaN), 1);
});

test("a well-formed stored view is read back", () => {
  assert.deepEqual(parseStoredReaderView({ page: 4, fit: "width", scale: 1.25 }), {
    page: 4,
    fit: "width",
    scale: 1.25,
  });
});

test("anything malformed in storage is ignored, not restored", () => {
  assert.equal(parseStoredReaderView(null), null);
  assert.equal(parseStoredReaderView("3"), null);
  assert.equal(parseStoredReaderView({ page: 4, fit: "sideways", scale: 1 }), null);
  assert.equal(parseStoredReaderView({ page: 0, fit: "page", scale: 1 }), null);
  assert.equal(parseStoredReaderView({ page: 2.5, fit: "page", scale: 1 }), null);
  assert.equal(parseStoredReaderView({ page: 2, fit: "page", scale: Number.NaN }), null);
  assert.equal(parseStoredReaderView({ page: 2, fit: "page", scale: 0 }), null);
});
