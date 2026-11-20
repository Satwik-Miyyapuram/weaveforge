/** Tab and Shift-Tab on list items nest and un-nest them; anywhere else they are left alone. */
import assert from "node:assert/strict";
import test from "node:test";
import { EditorSelection, EditorState, type StateCommand, type Transaction } from "@codemirror/state";
import { indentListLine, listIndentCommand } from "@/components/markdown/markdown-list-indent";

test("Tab indents a bullet, numbered and task item by two spaces", () => {
  assert.equal(indentListLine("- a", false), "  - a");
  assert.equal(indentListLine("1. a", false), "  1. a");
  assert.equal(indentListLine("* [ ] a", false), "  * [ ] a");
});

test("Shift-Tab takes back up to two leading spaces from a list item", () => {
  assert.equal(indentListLine("    - a", true), "  - a");
  assert.equal(indentListLine("  - a", true), "- a");
  assert.equal(indentListLine(" - a", true), "- a");
});

test("a line that is not a list item, or cannot move left, is left alone", () => {
  assert.equal(indentListLine("plain text", false), null);
  assert.equal(indentListLine("plain text", true), null);
  assert.equal(indentListLine("- a", true), null);
});

function run(command: StateCommand, doc: string, caret: number) {
  const state = EditorState.create({ doc, selection: EditorSelection.single(caret) });
  let next = state;
  const applied = command({
    state,
    dispatch: (tr: Transaction) => {
      next = tr.state;
    },
  });
  return { applied, doc: next.doc.toString() };
}

test("the Tab command nests the list item under the caret and reports handled", () => {
  const doc = "- one\n- two";
  const result = run(listIndentCommand(false), doc, doc.indexOf("two"));
  assert.equal(result.applied, true);
  assert.equal(result.doc, "- one\n  - two");
});

test("the Tab command does nothing outside a list, so the caret still moves as usual", () => {
  const result = run(listIndentCommand(false), "just a paragraph", 3);
  assert.equal(result.applied, false);
  assert.equal(result.doc, "just a paragraph");
});
