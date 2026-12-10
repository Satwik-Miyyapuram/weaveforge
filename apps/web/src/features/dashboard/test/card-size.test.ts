import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { CARD_SIZES, snapWidth, sizeName } from "../application/card-size";

describe("card sizes", () => {
  it("are S, M, L and W on the 12-column grid", () => {
    assert.deepEqual(CARD_SIZES.map((s) => [s.name, s.w]), [["S", 3], ["M", 6], ["L", 9], ["W", 12]]);
  });

  it("snap a dragged width to the nearest size", () => {
    assert.equal(snapWidth(4, 2, 12), 3);
    assert.equal(snapWidth(5, 2, 12), 6);
    assert.equal(snapWidth(11, 2, 12), 12);
  });

  it("stay inside the card's own limits", () => {
    assert.equal(snapWidth(12, 2, 6), 6);
    assert.equal(snapWidth(3, 4, 12), 6);
    // No size fits: the width is clamped instead.
    assert.equal(snapWidth(3, 4, 5), 4);
  });

  it("names a width by its size", () => {
    assert.equal(sizeName(6), "M");
    assert.equal(sizeName(5), undefined);
  });
});
