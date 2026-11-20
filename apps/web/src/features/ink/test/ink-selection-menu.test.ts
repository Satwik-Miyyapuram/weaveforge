/**
 * The tap menu on an ink page: the app's one context menu, listing what can be
 * done with the lasso's strokes and the clipboard (OneNote's mini menu).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { inkSelectionMenuItems } from "../ui/ink-selection-menu";

function actions(count: number, ran: string[]) {
  return {
    count,
    onCut: () => void ran.push("cut"),
    onCopy: () => void ran.push("copy"),
    onPaste: () => void ran.push("paste"),
    onDuplicate: () => void ran.push("duplicate"),
    onDelete: () => void ran.push("delete"),
  };
}

test("with strokes selected the menu cuts, copies, pastes, duplicates and deletes", () => {
  const ran: string[] = [];
  const items = inkSelectionMenuItems(actions(2, ran));
  assert.deepEqual(
    items.map((item) => item.id),
    ["cut", "copy", "paste", "duplicate", "delete"],
  );
  assert.ok(items.every((item) => !item.disabled));
  for (const item of items) item.onSelect?.();
  assert.deepEqual(ran, ["cut", "copy", "paste", "duplicate", "delete"]);
  assert.equal(items.find((item) => item.id === "delete")?.danger, true);
});

test("with nothing selected only paste is offered", () => {
  const items = inkSelectionMenuItems(actions(0, []));
  const enabled = items.filter((item) => !item.disabled).map((item) => item.id);
  assert.deepEqual(enabled, ["paste"]);
});

test("a surface without duplicate leaves it out", () => {
  const { onDuplicate: _drop, ...rest } = actions(1, []);
  const items = inkSelectionMenuItems(rest);
  assert.deepEqual(
    items.map((item) => item.id),
    ["cut", "copy", "paste", "delete"],
  );
});
