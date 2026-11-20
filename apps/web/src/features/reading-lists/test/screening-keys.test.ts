import assert from "node:assert/strict";
import test from "node:test";

import type { ScreeningDecision } from "@weaveforge/core";
import {
  applyDecision,
  isTypingTarget,
  screeningKeyAction,
} from "../ui/screening-keys";

test("I, E and M decide the focused item as include, exclude and unsure, in either case", () => {
  assert.deepEqual(screeningKeyAction({ key: "i", focused: 2, count: 5 }), { type: "decide", state: "included" });
  assert.deepEqual(screeningKeyAction({ key: "I", focused: 2, count: 5 }), { type: "decide", state: "included" });
  assert.deepEqual(screeningKeyAction({ key: "e", focused: 0, count: 1 }), { type: "decide", state: "excluded" });
  assert.deepEqual(screeningKeyAction({ key: "M", focused: 4, count: 5 }), { type: "decide", state: "unsure" });
});

test("ArrowDown and ArrowUp move the focus by one and stop at the ends", () => {
  assert.deepEqual(screeningKeyAction({ key: "ArrowDown", focused: 0, count: 3 }), { type: "move", index: 1 });
  assert.deepEqual(screeningKeyAction({ key: "ArrowDown", focused: 2, count: 3 }), { type: "move", index: 2 });
  assert.deepEqual(screeningKeyAction({ key: "ArrowUp", focused: 2, count: 3 }), { type: "move", index: 1 });
  assert.deepEqual(screeningKeyAction({ key: "ArrowUp", focused: 0, count: 3 }), { type: "move", index: 0 });
});

test("with nothing focused yet, ArrowDown lands on the first item", () => {
  assert.deepEqual(screeningKeyAction({ key: "ArrowDown", focused: -1, count: 3 }), { type: "move", index: 0 });
});

test("an empty list has no action for any key", () => {
  assert.equal(screeningKeyAction({ key: "i", focused: 0, count: 0 }), null);
  assert.equal(screeningKeyAction({ key: "ArrowDown", focused: 0, count: 0 }), null);
});

test("unrelated keys and modified shortcuts have no action", () => {
  assert.equal(screeningKeyAction({ key: "x", focused: 0, count: 3 }), null);
  assert.equal(screeningKeyAction({ key: "i", focused: 0, count: 3, modifier: true }), null);
  assert.equal(screeningKeyAction({ key: "ArrowDown", focused: 0, count: 3, modifier: true }), null);
});

test("keys typed into a text field have no action", () => {
  assert.equal(screeningKeyAction({ key: "i", focused: 0, count: 3, typing: true }), null);
  assert.equal(screeningKeyAction({ key: "ArrowDown", focused: 0, count: 3, typing: true }), null);
});

test("isTypingTarget is true for inputs, textareas, selects and editable content only", () => {
  assert.equal(isTypingTarget({ tagName: "INPUT" }), true);
  assert.equal(isTypingTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(isTypingTarget({ tagName: "SELECT" }), true);
  assert.equal(isTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: "LI" }), false);
  assert.equal(isTypingTarget({ tagName: "BUTTON" }), false);
  assert.equal(isTypingTarget(null), false);
});

function decision(id: string, itemId: string, reviewerId: string, state: ScreeningDecision["state"], stage: ScreeningDecision["stage"] = "title_abstract"): ScreeningDecision {
  return { id, itemId, reviewerId, state, stage, decidedAt: "2026-11-20T10:00:00Z" };
}

test("applyDecision replaces the same reviewer's decision on the same item and stage", () => {
  const before = [
    decision("d1", "item-1", "me", "unsure"),
    decision("d2", "item-1", "them", "included"),
  ];
  const after = applyDecision(before, decision("d3", "item-1", "me", "excluded"));
  assert.deepEqual(
    after.map((d) => [d.reviewerId, d.state]),
    [
      ["them", "included"],
      ["me", "excluded"],
    ],
  );
});

test("applyDecision keeps decisions on other items and other stages", () => {
  const before = [
    decision("d1", "item-1", "me", "unsure", "full_text"),
    decision("d2", "item-2", "me", "included"),
  ];
  const after = applyDecision(before, decision("d3", "item-1", "me", "excluded", "title_abstract"));
  assert.equal(after.length, 3);
  assert.ok(after.some((d) => d.id === "d1" && d.state === "unsure"));
  assert.ok(after.some((d) => d.id === "d2"));
  assert.ok(after.some((d) => d.id === "d3" && d.state === "excluded"));
});

test("applyDecision does not mutate the list it was given", () => {
  const before = [decision("d1", "item-1", "me", "unsure")];
  applyDecision(before, decision("d2", "item-1", "me", "included"));
  assert.equal(before.length, 1);
  assert.equal(before[0]?.state, "unsure");
});
