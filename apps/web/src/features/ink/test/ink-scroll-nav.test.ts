/** Ink scroll navigation: zoom anchoring, page keys and pan-start detection. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { anchoredScroll, isPanStart, keyScrollTarget } from "../ui/ink-scroll-nav";

test("zoom 2x keeps the content under the pointer still", () => {
  const r = anchoredScroll(
    { scrollTop: 100, scrollLeft: 0, scrollHeight: 1000, scrollWidth: 500 },
    { scrollHeight: 2000, scrollWidth: 1000 },
    { x: 50, y: 200 },
  );
  assert.deepEqual(r, { top: 400, left: 50 });
});

test("zoom out clamps the anchored scroll to zero", () => {
  const r = anchoredScroll(
    { scrollTop: 0, scrollLeft: 0, scrollHeight: 1000, scrollWidth: 1000 },
    { scrollHeight: 500, scrollWidth: 500 },
    { x: 0, y: 100 },
  );
  assert.equal(r.top, 0);
  assert.equal(r.left, 0);
});

test("identity sizes leave the scroll unchanged", () => {
  const r = anchoredScroll(
    { scrollTop: 240, scrollLeft: 30, scrollHeight: 900, scrollWidth: 700 },
    { scrollHeight: 900, scrollWidth: 700 },
    { x: 120, y: 80 },
  );
  assert.deepEqual(r, { top: 240, left: 30 });
});

test("zero before-height uses ratio 1 and keeps the scroll", () => {
  const r = anchoredScroll(
    { scrollTop: 75, scrollLeft: 10, scrollHeight: 0, scrollWidth: 0 },
    { scrollHeight: 800, scrollWidth: 600 },
    { x: 20, y: 30 },
  );
  assert.deepEqual(r, { top: 75, left: 10 });
});

test("PageDown advances 90% of the viewport", () => {
  assert.equal(keyScrollTarget("PageDown", { scrollTop: 0, clientHeight: 500, scrollHeight: 3000 }), 450);
});

test("PageUp clamps at zero", () => {
  assert.equal(keyScrollTarget("PageUp", { scrollTop: 100, clientHeight: 500, scrollHeight: 3000 }), 0);
});

test("Home goes to the top", () => {
  assert.equal(keyScrollTarget("Home", { scrollTop: 900, clientHeight: 500, scrollHeight: 3000 }), 0);
});

test("End goes to the bottom", () => {
  assert.equal(keyScrollTarget("End", { scrollTop: 0, clientHeight: 500, scrollHeight: 3000 }), 2500);
});

test("PageDown near the end clamps to the bottom", () => {
  assert.equal(keyScrollTarget("PageDown", { scrollTop: 2400, clientHeight: 500, scrollHeight: 3000 }), 2500);
});

test("non-scroll key returns null", () => {
  assert.equal(keyScrollTarget("a", { scrollTop: 0, clientHeight: 500, scrollHeight: 3000 }), null);
});

test("content shorter than the viewport: End is zero", () => {
  assert.equal(keyScrollTarget("End", { scrollTop: 0, clientHeight: 500, scrollHeight: 300 }), 0);
});

test("isPanStart: middle button pans", () => {
  assert.equal(isPanStart(1, "mouse", false), true);
});

test("isPanStart: left button with Space held pans", () => {
  assert.equal(isPanStart(0, "mouse", true), true);
});

test("isPanStart: plain left button inks", () => {
  assert.equal(isPanStart(0, "mouse", false), false);
});

test("isPanStart: pen barrel/middle is not a pan", () => {
  assert.equal(isPanStart(1, "pen", false), false);
});

test("isPanStart: touch with Space is not a pan", () => {
  assert.equal(isPanStart(0, "touch", true), false);
});

test("isPanStart: right button with Space is not a pan", () => {
  assert.equal(isPanStart(2, "mouse", true), false);
});
