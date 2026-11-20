import { test } from "node:test";
import assert from "node:assert/strict";

import { canvasKeyAction, focusesOnPress } from "../application/canvas-keys";

const ready = { screenActive: true, focusWithin: true, editing: false, textEntry: false };
const press = (key: string, ctrl = false, shift = false) => ({ key, ctrl, shift });

test("Backspace and Delete remove the selection only while the canvas is on show and focused", () => {
  assert.deepEqual(canvasKeyAction(ready, press("Backspace")), { kind: "delete" });
  assert.deepEqual(canvasKeyAction(ready, press("Delete")), { kind: "delete" });
});

test("the canvas off screen never takes the delete keys", () => {
  assert.equal(canvasKeyAction({ ...ready, screenActive: false }, press("Delete")), null);
});

test("keys pressed elsewhere on the page never delete a node", () => {
  assert.equal(canvasKeyAction({ ...ready, focusWithin: false }, press("Delete")), null);
});

test("keys typed into a text card or a field edit the text, not the canvas", () => {
  assert.equal(canvasKeyAction({ ...ready, editing: true }, press("Delete")), null);
  assert.equal(canvasKeyAction({ ...ready, editing: true }, press("z", true)), null);
});

test("keys typed into a toolbar field stay in the field: no delete, no undo, no nudge", () => {
  const field = { ...ready, textEntry: true };
  assert.equal(canvasKeyAction(field, press("Backspace")), null);
  assert.equal(canvasKeyAction(field, press("Delete")), null);
  assert.equal(canvasKeyAction(field, press("z", true)), null);
  assert.equal(canvasKeyAction(field, press("ArrowLeft")), null);
});

test("Ctrl+Z undoes; Ctrl+Shift+Z and Ctrl+Y redo", () => {
  assert.deepEqual(canvasKeyAction(ready, press("z", true)), { kind: "undo" });
  assert.deepEqual(canvasKeyAction(ready, press("Z", true, true)), { kind: "redo" });
  assert.deepEqual(canvasKeyAction(ready, press("y", true)), { kind: "redo" });
  assert.equal(canvasKeyAction(ready, press("c", true)), null);
});

test("arrow keys nudge the selection one pixel, ten with Shift", () => {
  assert.deepEqual(canvasKeyAction(ready, press("ArrowLeft")), { kind: "nudge", dx: -1, dy: 0 });
  assert.deepEqual(canvasKeyAction(ready, press("ArrowDown", false, true)), { kind: "nudge", dx: 0, dy: 10 });
  assert.equal(canvasKeyAction(ready, press("a")), null);
});

test("V, T, P and E pick a tool, as in the PDF reader; other letters do nothing", () => {
  assert.deepEqual(canvasKeyAction(ready, press("v")), { kind: "mode", mode: "select" });
  assert.deepEqual(canvasKeyAction(ready, press("T")), { kind: "mode", mode: "type" });
  assert.deepEqual(canvasKeyAction(ready, press("p")), { kind: "mode", mode: "pen" });
  assert.deepEqual(canvasKeyAction(ready, press("e")), { kind: "mode", mode: "eraser" });
  assert.equal(canvasKeyAction(ready, press("x")), null);
  assert.equal(canvasKeyAction(ready, press("p", true)), null, "Ctrl+P is the app's, not a tool");
  assert.equal(canvasKeyAction({ ...ready, textEntry: true }, press("p")), null, "typing a p stays a p");
});

test("Esc clears the selection, Ctrl+A selects everything, Ctrl+0 fits the page", () => {
  assert.deepEqual(canvasKeyAction(ready, press("Escape")), { kind: "deselect" });
  assert.deepEqual(canvasKeyAction(ready, press("a", true)), { kind: "selectAll" });
  assert.deepEqual(canvasKeyAction(ready, press("0", true)), { kind: "fit" });
  assert.equal(canvasKeyAction({ ...ready, editing: true }, press("a", true)), null, "Ctrl+A in a card selects its text");
});

test("a press takes focus into the canvas only while it is on show, never from a text field", () => {
  assert.equal(focusesOnPress({ screenActive: true, textEntry: false }), true);
  assert.equal(focusesOnPress({ screenActive: false, textEntry: false }), false, "a hidden canvas keeps focus where it is");
  assert.equal(focusesOnPress({ screenActive: true, textEntry: true }), false, "typing in a field is not stolen");
});
