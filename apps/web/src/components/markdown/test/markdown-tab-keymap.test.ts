import assert from "node:assert/strict";
import test from "node:test";
import { acceptCompletion } from "@codemirror/autocomplete";
import { indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { isShiftedRedoKey, markdownHistoryKeymap, markdownTabKeymap } from "@/components/markdown/markdown-editor-extensions";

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

/** With Caps Lock on, Ctrl+Shift+Z reports key "z", which CodeMirror reads as Ctrl-z (undo). */
test("Ctrl+Shift+Z redoes even when the key comes as a lowercase z", () => {
  const press = (key: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean }) => ({
    key,
    code: "KeyZ",
    ctrlKey: Boolean(mods.ctrl),
    metaKey: Boolean(mods.meta),
    shiftKey: Boolean(mods.shift),
    altKey: Boolean(mods.alt),
  });
  assert.equal(isShiftedRedoKey(press("z", { ctrl: true, shift: true })), true);
  assert.equal(isShiftedRedoKey(press("z", { meta: true, shift: true })), true);
  // The keymap already handles an uppercase Z; plain undo and AltGr chords stay out.
  assert.equal(isShiftedRedoKey(press("Z", { ctrl: true, shift: true })), false);
  assert.equal(isShiftedRedoKey(press("z", { ctrl: true })), false);
  assert.equal(isShiftedRedoKey(press("z", { ctrl: true, shift: true, alt: true })), false);
  assert.equal(isShiftedRedoKey({ ...press("z", { ctrl: true, shift: true }), code: "KeyY" }), false);
});
