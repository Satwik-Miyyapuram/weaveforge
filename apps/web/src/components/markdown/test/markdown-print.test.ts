/**
 * Printing a markdown note: Ctrl+Shift+P and the editor's right-click "Print…"
 * print the note in this editor and nothing else, on as many A4 sheets as it
 * needs. The print document and the command are tested without a DOM; the
 * frame that sends it to the printer is checked in WeaveForge Dev.
 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { editorMenuItems, type EditorMenuContext } from "../markdown-context-menu";
import { notePrint, notePrintBindings, notePrintDocument, printerFor } from "../markdown-print";
import { loadTestCore } from "../../../lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

/** A keymap command only reads `view.state`; a state is all it needs here. */
const viewOf = (state: EditorState) => ({ state }) as unknown as EditorView;

function runShortcut(state: EditorState): boolean {
  const binding = notePrintBindings.find((b) => b.key === "Mod-Shift-p");
  assert.ok(binding?.run, "Mod-Shift-p is bound");
  return binding.run(viewOf(state));
}

test("the print document is A4 and holds the note, rendered", () => {
  const html = notePrintDocument("# Results\n\nThe **effect** held.");
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /@page\s*\{[^}]*size:\s*A4/);
  assert.match(html, /<h1[^>]*>Results<\/h1>/);
  assert.match(html, /<strong>effect<\/strong>/);
});

test("the print document holds only the note it was given", () => {
  const a = notePrintDocument("# Note A\n\nalpha text");
  assert.ok(a.includes("alpha text"));
  assert.ok(!a.includes("beta text"));
});

test("a long note flows onto more sheets: nothing clipped or cut short", () => {
  const paragraphs = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} of the long note.`);
  const html = notePrintDocument(paragraphs.join("\n\n"));
  assert.ok(html.includes("Paragraph 0 of the long note."));
  assert.ok(html.includes("Paragraph 299 of the long note."));
  // A fixed height or hidden overflow would print one sheet and drop the rest.
  assert.doesNotMatch(html, /overflow\s*:\s*(hidden|clip|auto|scroll)/);
  assert.doesNotMatch(html, /height\s*:\s*\d+(vh|%|px|mm)/);
  assert.doesNotMatch(html, /position\s*:\s*(fixed|absolute)/);
});

test("the title is the note's first heading, escaped; Note when it has none", () => {
  assert.match(notePrintDocument("# Fish <and> chips\n\ntext"), /<title>Fish &lt;and&gt; chips<\/title>/);
  assert.match(notePrintDocument("no heading here"), /<title>Note<\/title>/);
});

test("Ctrl+Shift+P prints this editor's note only", () => {
  const printed: string[] = [];
  const print = (markdown: string) => printed.push(markdown);
  const left = EditorState.create({ doc: "# Left\n\nleft body", extensions: notePrint(print) });
  const right = EditorState.create({ doc: "# Right\n\nright body", extensions: notePrint(print) });

  assert.equal(runShortcut(right), true);
  assert.deepEqual(printed, ["# Right\n\nright body"]);
  assert.equal(runShortcut(left), true);
  assert.deepEqual(printed, ["# Right\n\nright body", "# Left\n\nleft body"]);
});

test("an editor that is not a note (no notePrint) does not take the shortcut", () => {
  const field = EditorState.create({ doc: "a form field" });
  assert.equal(printerFor(field), undefined);
  // Not handled, so the key falls through to the command palette.
  assert.equal(runShortcut(field), false);
});

function ctx(over: Partial<EditorMenuContext> = {}): EditorMenuContext {
  const noop = () => undefined;
  return {
    hasSelection: false,
    readOnly: false,
    apply: noop,
    cut: noop,
    copy: noop,
    paste: noop,
    pasteFormatted: noop,
    pastePlain: noop,
    selectAll: noop,
    spellcheck: true,
    toggleSpellcheck: noop,
    ...over,
  };
}

test("right-click offers Print… with the shortcut, with or without a selection", () => {
  for (const hasSelection of [false, true]) {
    let printed = 0;
    const items = editorMenuItems(ctx({ hasSelection, print: () => printed++ }));
    const item = items.find((i) => i.id === "print");
    assert.ok(item, `print item (selection: ${hasSelection})`);
    assert.equal(item.label, "Print…");
    assert.equal(item.accelerator, "Ctrl+Shift+P");
    item.onSelect?.();
    assert.equal(printed, 1);
  }
});

test("right-click has no Print… in an editor that is not a note", () => {
  assert.equal(editorMenuItems(ctx()).find((i) => i.id === "print"), undefined);
  assert.equal(editorMenuItems(ctx({ hasSelection: true })).find((i) => i.id === "print"), undefined);
});
