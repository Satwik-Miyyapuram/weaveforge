/**
 * The lasso menu: Delete is the bin icon alone, never a stroke count.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { InkSelectionChip } from "../ui/ink-selection-chip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("the lasso menu's Delete is an icon without the stroke count", () => {
  let deleted = 0;
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(InkSelectionChip, { count: 1958, onCopy() {}, onDelete: () => deleted++ }));
  });
  const text = JSON.stringify(tree.toJSON());
  assert.doesNotMatch(text, /1958/);
  const remove = tree.root.find((node) => node.type === "button" && node.props["aria-label"] === "Delete");
  act(() => remove.props.onClick());
  assert.equal(deleted, 1);
  act(() => tree.unmount());
});
