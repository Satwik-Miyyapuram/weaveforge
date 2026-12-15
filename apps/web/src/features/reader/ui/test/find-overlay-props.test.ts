/**
 * The reader builds each page's projection fresh on every render, so the find
 * overlay's `memo` saw a new prop every time and re-ran `locateMention` for
 * every match on every scroll frame. Equal projections now count as the same.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { sameFindOverlayProps } from "../find-overlay";

const projection = { pageWidth: 612, pageHeight: 792, scale: 1.5, rotation: 0 };
const base = { matches: [], active: -1, pageIndex: 0, items: [], projection };

test("a rebuilt projection with the same numbers is the same", () => {
  assert.equal(sameFindOverlayProps(base, { ...base, projection: { ...projection } }), true);
});

test("a changed zoom, rotation or page size is not", () => {
  for (const change of [{ scale: 2 }, { rotation: 90 }, { pageWidth: 600 }, { pageHeight: 800 }]) {
    assert.equal(sameFindOverlayProps(base, { ...base, projection: { ...projection, ...change } }), false);
  }
});

test("other props still compare by identity", () => {
  assert.equal(sameFindOverlayProps(base, { ...base, matches: [] }), false);
  assert.equal(sameFindOverlayProps(base, { ...base, items: [] }), false);
  assert.equal(sameFindOverlayProps(base, { ...base, active: 0 }), false);
  assert.equal(sameFindOverlayProps(base, { ...base, pageIndex: 1 }), false);
});
