/**
 * 0.9.12 files sharing: when the shared copy and the file changed the same lines,
 * the owner picks per block (mine / theirs / both) before anything is written.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";
import type { MergeBlock } from "@weaveforge/wasm";

import { loadTestCore } from "@/lib/test/load-test-core";
import { MergeView } from "../ui/merge-view";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

before(async () => {
  await loadTestCore();
});

const blocks: MergeBlock[] = [
  { kind: "same", lines: ["a"] },
  { kind: "conflict", mine: ["mine 1"], theirs: ["theirs 1"] },
  { kind: "same", lines: ["b"] },
  { kind: "conflict", mine: ["mine 2"], theirs: ["theirs 2"] },
];

function render() {
  const done: string[] = [];
  let cancelled = 0;
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(MergeView, { blocks, onDone: (text: string) => void done.push(text), onCancel: () => void cancelled++ }));
  });
  const button = (label: string, nth = 0) => root.root.findAll((n: ReactTestInstance) => n.type === "button" && text(n) === label)[nth]!;
  return { root, done, cancelled: () => cancelled, button };
}

function text(n: ReactTestInstance): string {
  return n.children.map((c) => (typeof c === "string" ? c : text(c))).join("");
}

test("nothing is brought in until every conflict has a pick", () => {
  const { button } = render();
  assert.equal(button("Bring in").props.disabled, true);
  act(() => button("Keep mine", 0).props.onClick());
  assert.equal(button("Bring in").props.disabled, true);
  act(() => button("Keep theirs", 1).props.onClick());
  assert.equal(button("Bring in").props.disabled, false);
});

test("the picks build the body with the unchanged lines around them", () => {
  const { button, done } = render();
  act(() => button("Keep theirs", 0).props.onClick());
  act(() => button("Keep both", 1).props.onClick());
  act(() => button("Bring in").props.onClick());
  assert.deepEqual(done, ["a\ntheirs 1\nb\nmine 2\ntheirs 2"]);
});

test("a pick can be changed, and the chosen one is marked", () => {
  const { button, done } = render();
  act(() => button("Keep theirs", 0).props.onClick());
  act(() => button("Keep mine", 0).props.onClick());
  act(() => button("Keep mine", 1).props.onClick());
  assert.equal(button("Keep mine", 0).props["aria-pressed"], true);
  assert.equal(button("Keep theirs", 0).props["aria-pressed"], false);
  act(() => button("Bring in").props.onClick());
  assert.deepEqual(done, ["a\nmine 1\nb\nmine 2"]);
});

test("cancel writes nothing", () => {
  const { button, done, cancelled } = render();
  act(() => button("Cancel").props.onClick());
  assert.equal(cancelled(), 1);
  assert.deepEqual(done, []);
});
