/**
 * A page jump smooth-scrolls to its page. The scroll effect also re-runs when the
 * renderer changes (scale, content), mid-flight; scrolling again then stopped the
 * jump at the page passing by (typing 1 from page 13 landed on page 2 or 6). A
 * re-run also used up the page tracker's "do not scroll" flag, so its next step
 * scrolled back to the page passing by (landing on page 6 or 8). Two tracker
 * steps before one render (10 -> 9, then 10 -> 8) shared that one flag, so the
 * second one scrolled to page 8 and stopped the jump there.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pageScrollStep, trackerFollows } from "../ui/pdf-reader/page-scroll-target";

const none: number[] = [];

test("a new page scrolls", () => {
  const doc = {};
  assert.deepEqual(pageScrollStep(null, doc, 7, none, false), { scrollTo: 7, tracked: [], clearHeld: false });
  assert.deepEqual(pageScrollStep({ doc, page: 13 }, doc, 1, none, false), { scrollTo: 1, tracked: [], clearHeld: false });
});

test("the same page in the same document does not scroll again", () => {
  const doc = {};
  assert.deepEqual(pageScrollStep({ doc, page: 2 }, doc, 2, none, false), { scrollTo: null, tracked: [], clearHeld: false });
});

test("a new document scrolls even to the same page number", () => {
  assert.deepEqual(pageScrollStep({ doc: {}, page: 1 }, {}, 1, [1], false), { scrollTo: 1, tracked: [], clearHeld: false });
});

test("a page the tracker followed the scroll to does not scroll", () => {
  const doc = {};
  assert.deepEqual(pageScrollStep({ doc, page: 7 }, doc, 6, [6], false), { scrollTo: null, tracked: [], clearHeld: false });
});

test("two tracker pages rendered one by one both stay unscrolled", () => {
  const doc = {};
  const first = pageScrollStep({ doc, page: 10 }, doc, 9, [9, 8], false);
  assert.deepEqual(first, { scrollTo: null, tracked: [8], clearHeld: false });
  assert.deepEqual(pageScrollStep({ doc, page: 9 }, doc, 8, first.tracked, false), { scrollTo: null, tracked: [], clearHeld: false });
});

test("two tracker pages rendered at once leave no stale page behind", () => {
  const doc = {};
  assert.deepEqual(pageScrollStep({ doc, page: 10 }, doc, 8, [9, 8], false), { scrollTo: null, tracked: [], clearHeld: false });
});

test("a re-run on the same page keeps the tracker's pages", () => {
  const doc = {};
  assert.deepEqual(pageScrollStep({ doc, page: 7 }, doc, 7, [6], false), { scrollTo: null, tracked: [6], clearHeld: false });
});

test("a page change while a zoom holds the view does not scroll, and releases the hold", () => {
  const doc = {};
  assert.deepEqual(pageScrollStep({ doc, page: 7 }, doc, 6, none, true), { scrollTo: null, tracked: [], clearHeld: true });
});

test("the reader's page scroll goes through it", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../ui/pdf-reader/pdf-reader.tsx", import.meta.url), "utf8");
  assert.match(src, /pageScrollStep\(pageScrolled\.current, pdf, viewport\.page, trackedPages\.current, suppressPageScrollRef\.current\)/);
  assert.match(src, /trackedPages\.current = \[\.\.\.trackedPages\.current, bestPage\]/);
});

// Typing 13 then Previous went to page 3: the tracker had moved the page to each
// one the jump passed, so Previous stepped back from the page passing by.
test("mid-jump the tracker holds the target; it follows again at the target or with no jump", () => {
  assert.equal(trackerFollows(13, 4), false);
  assert.equal(trackerFollows(13, 12), false);
  assert.equal(trackerFollows(13, 13), true);
  assert.equal(trackerFollows(null, 4), true);
});

test("the reader marks its own jumps and ends them when the scroll stops", () => {
  const src = readFileSync(new URL("../ui/pdf-reader/pdf-reader.tsx", import.meta.url), "utf8");
  assert.match(src, /trackerFollows\(jumping\.current, bestPage\)/);
  assert.match(src, /jumping\.current = step\.scrollTo/);
  assert.match(src, /\["scrollend", "wheel", "touchstart", "pointerdown"\]/);
});
