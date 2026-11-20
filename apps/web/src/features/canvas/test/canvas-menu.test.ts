import assert from "node:assert/strict";
import test from "node:test";

import { canvasMenuItems, type CanvasMenuCommand } from "../ui/canvas-menu";

const ids = (items: ReturnType<typeof canvasMenuItems>) => items.map((item) => item.id);

test("right-click on selected items offers duplicate, delete and select all", () => {
  assert.deepEqual(ids(canvasMenuItems(2, () => {})), ["duplicate", "delete", "sep", "select-all"]);
});

test("right-click on empty page offers to add a text box or group there, select all and fit", () => {
  assert.deepEqual(ids(canvasMenuItems(0, () => {})), ["text", "group", "sep", "select-all", "fit"]);
});

test("each item runs its command; delete is drawn as destructive", () => {
  const ran: CanvasMenuCommand[] = [];
  const items = [...canvasMenuItems(1, (c) => ran.push(c)), ...canvasMenuItems(0, (c) => ran.push(c))];
  for (const item of items) item.onSelect?.();
  assert.deepEqual(ran, ["duplicate", "delete", "select-all", "text", "group", "select-all", "fit"]);
  assert.equal(items.find((item) => item.id === "delete")?.danger, true);
});
