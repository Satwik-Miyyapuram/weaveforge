/**
 * The header count line (design rules §3): "41 papers · 17 read · 9 skimmed"
 * reads as 41 papers [17 read] [9 skimmed], each chip coloured by its state word.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { headCount, stateOf } from "../head-count";

test("state words map to the five states, problem first", () => {
  assert.equal(stateOf("1 overdue"), "problem");
  assert.equal(stateOf("2 failed"), "problem");
  assert.equal(stateOf("9 skimmed"), "attention");
  assert.equal(stateOf("2 suggestions"), "attention");
  assert.equal(stateOf("3 running"), "active");
  assert.equal(stateOf("17 read"), "done");
  assert.equal(stateOf("4 finished"), "done");
  assert.equal(stateOf("38 items"), "idle");
});

test("a count line splits into a lead and state chips", () => {
  assert.deepEqual(headCount("41 papers · 17 read · 9 skimmed"), {
    lead: "41 papers",
    chips: [
      { text: "17 read", state: "done" },
      { text: "9 skimmed", state: "attention" },
    ],
  });
  assert.deepEqual(headCount("5 lists • 38 items")?.chips, [{ text: "38 items", state: "idle" }]);
});

test("zero chips are dropped and a bare count has none", () => {
  assert.deepEqual(headCount("12 papers · 0 read")?.chips, []);
  assert.deepEqual(headCount("9 notes"), { lead: "9 notes", chips: [] });
});

test("a line that does not start with a count is no count line", () => {
  assert.equal(headCount("AI safety"), null);
  assert.equal(headCount("Code for the experiments"), null);
  assert.equal(headCount(""), null);
  assert.equal(headCount(undefined), null);
});

test("the compare view's chips: ticked runs are active, the best run is done", () => {
  assert.equal(stateOf("3 ticked"), "active");
  assert.equal(stateOf("best NLL: exp-04"), "done");
});
