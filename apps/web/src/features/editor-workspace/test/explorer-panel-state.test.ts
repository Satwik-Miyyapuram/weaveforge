import { test } from "node:test";
import assert from "node:assert/strict";

import {
  explorerEmptyAction,
  nextTypeAheadBuffer,
  typeAheadTarget,
} from "../application/explorer-panel-state";

test("type-ahead: a single letter jumps to the next row after the focused one, ignoring case", () => {
  assert.equal(typeAheadTarget(["Alpha", "Beta", "alps", "Gamma"], 0, "a"), 2);
  assert.equal(typeAheadTarget(["Alpha", "Beta", "alps", "Gamma"], 2, "A"), 0);
});

test("type-ahead: a longer prefix may stay on the focused row when it already matches", () => {
  assert.equal(typeAheadTarget(["Alpha", "Beta", "alps"], 0, "al"), 0);
  assert.equal(typeAheadTarget(["Alpha", "Beta", "alps"], 2, "al"), 2);
});

test("type-ahead: the search wraps past the end and finds nothing when no name matches", () => {
  assert.equal(typeAheadTarget(["Alpha", "Beta", "Gamma"], 2, "a"), 0);
  assert.equal(typeAheadTarget(["Alpha", "Beta"], 0, "z"), null);
  assert.equal(typeAheadTarget([], 0, "a"), null);
});

test("type-ahead buffer: keys within one second append, a later key starts again", () => {
  assert.equal(nextTypeAheadBuffer("", 0, 0, "a"), "a");
  assert.equal(nextTypeAheadBuffer("a", 0, 999, "b"), "ab");
  assert.equal(nextTypeAheadBuffer("ab", 100, 600, "c"), "abc");
  assert.equal(nextTypeAheadBuffer("a", 0, 1000, "b"), "b");
});

test("empty explorer offers a New note action", () => {
  assert.deepEqual(explorerEmptyAction("", 0), { kind: "new-note" });
  assert.deepEqual(explorerEmptyAction("   ", 0), { kind: "new-note" });
});

test("a filter with no hits offers Create with the trimmed query as the title", () => {
  assert.deepEqual(explorerEmptyAction("  Methods ", 0), { kind: "create", title: "Methods" });
});

test("no action when the tree has rows or the filter matched something", () => {
  assert.equal(explorerEmptyAction("", 3), null);
  assert.equal(explorerEmptyAction("Methods", 2), null);
});
