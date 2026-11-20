/**
 * Typing that leaves the headings alone keeps the same outline (0.9.6 N1).
 *
 * The outline feeds the explorer's sections; a new array per keystroke made
 * the explorer re-walk every tree node on every key.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import type { WorkspaceTreeNode } from "@weaveforge/wasm";
import { keepOutline } from "../ui/use-outline";

function row(index: number, label: string, level = 2): WorkspaceTreeNode {
  return {
    key: `outline:${index}:${label.toLowerCase()}`,
    kind: "folder",
    label,
    path: label.toLowerCase(),
    children: [],
    headingLevel: level,
  };
}

test("the same headings keep the previous array", () => {
  const before = [row(0, "Intro"), row(1, "Method")];
  const after = [row(0, "Intro"), row(1, "Method")];
  assert.equal(keepOutline(before, after), before);
});

test("a changed, added or removed heading gives the new array", () => {
  const before = [row(0, "Intro"), row(1, "Method")];
  const renamed = [row(0, "Intro"), row(1, "Methods")];
  const releveled = [row(0, "Intro"), row(1, "Method", 3)];
  const added = [...before, row(2, "Results")];
  const removed = [row(0, "Intro")];
  assert.equal(keepOutline(before, renamed), renamed);
  assert.equal(keepOutline(before, releveled), releveled);
  assert.equal(keepOutline(before, added), added);
  assert.equal(keepOutline(before, removed), removed);
});

test("no previous outline gives the new one", () => {
  const next = [row(0, "Intro")];
  assert.equal(keepOutline(undefined, next), next);
});
