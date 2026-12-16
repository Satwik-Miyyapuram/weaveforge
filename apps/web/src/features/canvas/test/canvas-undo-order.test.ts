import { test } from "node:test";
import assert from "node:assert/strict";

import { emptyUndoOrder, syncSteps, takeStep, type UndoOrder } from "../application/canvas-undo-order";

const both = { card: true, ink: true };

test("Undo takes the newest step, even with an older step of the other kind below it", () => {
  let order: UndoOrder = emptyUndoOrder();
  order = syncSteps(order, "ink", 1, 0); // stroke 1
  order = syncSteps(order, "card", 1, 0); // card change
  order = syncSteps(order, "ink", 2, 0); // stroke 2
  assert.equal(takeStep(order, "undo", both), "ink");
  order = syncSteps(order, "ink", 1, 1);
  assert.equal(takeStep(order, "undo", both), "card", "the card change sits above stroke 1");
  order = syncSteps(order, "card", 0, 1);
  assert.equal(takeStep(order, "undo", both), "ink");
});

test("Redo puts steps back in reverse order of their undo", () => {
  let order: UndoOrder = emptyUndoOrder();
  order = syncSteps(order, "card", 1, 0);
  order = syncSteps(order, "ink", 1, 0);
  order = syncSteps(order, "ink", 0, 1);
  order = syncSteps(order, "card", 0, 1);
  assert.equal(takeStep(order, "redo", both), "card");
  order = syncSteps(order, "card", 1, 0);
  assert.equal(takeStep(order, "redo", both), "ink");
  order = syncSteps(order, "ink", 1, 0);
  assert.deepEqual(order, { undo: ["card", "ink"], redo: [] });
});

test("a new step clears its own kind's redo and keeps the other's", () => {
  let order: UndoOrder = emptyUndoOrder();
  order = syncSteps(order, "card", 1, 0);
  order = syncSteps(order, "ink", 1, 0);
  order = syncSteps(order, "ink", 0, 1);
  order = syncSteps(order, "card", 0, 1);
  order = syncSteps(order, "ink", 1, 0); // a new stroke drops the undone one
  assert.deepEqual(order, { undo: ["ink"], redo: ["card"] });
});

test("an ink undo made by the ink page's own keys moves the ink step across", () => {
  let order: UndoOrder = emptyUndoOrder();
  order = syncSteps(order, "ink", 1, 0);
  order = syncSteps(order, "card", 1, 0);
  order = syncSteps(order, "ink", 0, 1);
  assert.deepEqual(order, { undo: ["card"], redo: ["ink"] });
});

test("a kind that drops steps without a redo (a page change, a capped log) loses its newest entries", () => {
  let order: UndoOrder = emptyUndoOrder();
  order = syncSteps(order, "ink", 2, 0);
  order = syncSteps(order, "card", 1, 0);
  order = syncSteps(order, "ink", 0, 0);
  assert.deepEqual(order, { undo: ["card"], redo: [] });
});

test("when the top step's kind cannot act, the other kind's step is taken", () => {
  const order: UndoOrder = { undo: ["card", "ink"], redo: [] };
  assert.equal(takeStep(order, "undo", { card: true, ink: false }), "card");
  assert.equal(takeStep(order, "undo", { card: false, ink: false }), null);
  assert.equal(takeStep(emptyUndoOrder(), "undo", { card: false, ink: true }), "ink");
});

test("an unchanged count leaves the order as it was", () => {
  const order: UndoOrder = { undo: ["card"], redo: [] };
  assert.equal(syncSteps(order, "card", 1, 0), order);
});
