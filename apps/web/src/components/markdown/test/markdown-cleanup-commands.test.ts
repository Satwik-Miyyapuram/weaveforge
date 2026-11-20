/** The "Clean up text" submenu: the on-demand cleanups, listed once and runnable by id. */
import assert from "node:assert/strict";
import test from "node:test";
import { EditorSelection, EditorState, type Transaction } from "@codemirror/state";
import { cleanupCommands } from "@/components/markdown/markdown-paste-cleanup";
import { readyCore } from "@/lib/rust-core";

const settings = () => readyCore().defaultPasteSettings();

test("the cleanup list names each on-demand cleanup in menu order", () => {
  const list = cleanupCommands(settings);
  assert.deepEqual(
    list.map((c) => [c.id, c.label]),
    [
      ["clean", "Clean up pasted text"],
      ["terminal", "Rejoin terminal lines"],
      ["pdf", "Repair text copied from a PDF"],
      ["table", "Tab-separated to table"],
      ["commas-inside", "Move commas inside quotes"],
      ["commas-outside", "Move commas outside quotes"],
    ],
  );
});

test("a listed cleanup runs on the selection and rewrites only it", () => {
  const doc = "keep this\na\tb\n1\t2";
  const table = cleanupCommands(settings).find((c) => c.id === "table")!;
  const from = doc.indexOf("a\t");
  const state = EditorState.create({ doc, selection: EditorSelection.single(from, doc.length) });
  let next = state;
  const applied = table.run({
    state,
    dispatch: (tr: Transaction) => {
      next = tr.state;
    },
  });
  assert.equal(applied, true);
  const out = next.doc.toString();
  assert.ok(out.startsWith("keep this\n"), out);
  assert.ok(out.includes("| a | b |"), out);
  assert.ok(!out.includes("\t"), out);
});
