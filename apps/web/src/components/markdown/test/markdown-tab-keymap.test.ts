import assert from "node:assert/strict";
import test from "node:test";
import { acceptCompletion } from "@codemirror/autocomplete";
import { indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { markdownHistoryKeymap, markdownTabKeymap } from "@/components/markdown/markdown-editor-extensions";

/** Tab never leaves the editor: it takes the open suggestion, else indents; Shift-Tab outdents. */
test("Tab accepts an open completion first, then indents", () => {
  const tabs = markdownTabKeymap.filter((b) => b.key === "Tab").map((b) => b.run);
  assert.deepEqual(tabs, [acceptCompletion, indentMore]);
});

test("Shift-Tab outdents", () => {
  const binding = markdownTabKeymap.find((b) => b.key === "Tab" && b.shift);
  assert.equal(binding?.shift, indentLess);
});

/** Docs-style history keys on every platform: Ctrl+Z undoes, Ctrl+Y and Ctrl+Shift+Z redo (CodeMirror binds Shift on mac and Linux only). */
test("Mod-Shift-z redoes everywhere, Mod-z undoes and Mod-y redoes", () => {
  const run = (key: string) => markdownHistoryKeymap.filter((b) => b.key === key).map((b) => b.run);
  assert.ok(run("Mod-Shift-z").includes(redo));
  assert.ok(run("Mod-z").includes(undo));
  assert.ok(run("Mod-y").includes(redo));
});
