/**
 * The reader marks its scroller while a text selection lies in it, so the
 * text layer paints the selection swatch (reader.css hides plain runs).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { selectionInside } from "../use-text-selection-paint";

const inside = { id: "in" } as unknown as Node;
const outside = { id: "out" } as unknown as Node;
const root = { contains: (n: Node | null) => n === inside } as unknown as Node;

test("a collapsed or missing selection is not a selection", () => {
  assert.equal(selectionInside(null, root), false);
  assert.equal(selectionInside({ isCollapsed: true, anchorNode: inside, focusNode: inside }, root), false);
});

test("a selection with either end in the reader counts", () => {
  assert.equal(selectionInside({ isCollapsed: false, anchorNode: inside, focusNode: inside }, root), true);
  assert.equal(selectionInside({ isCollapsed: false, anchorNode: outside, focusNode: inside }, root), true);
  assert.equal(selectionInside({ isCollapsed: false, anchorNode: inside, focusNode: outside }, root), true);
});

test("a selection elsewhere does not", () => {
  assert.equal(selectionInside({ isCollapsed: false, anchorNode: outside, focusNode: outside }, root), false);
  assert.equal(selectionInside({ isCollapsed: false, anchorNode: null, focusNode: null }, root), false);
});
