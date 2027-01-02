"use client";

import { EditorSelection, type ChangeSpec, type StateCommand } from "@codemirror/state";
import { EditorView, type Command, type KeyBinding } from "@codemirror/view";
import type { CommaPlacement, PasteSettings, PdfTextOptions } from "@weaveforge/wasm";
import { afterUrlPaste, type RemotePasteOptions } from "@/components/markdown/markdown-remote-paste";
import { delimitedToLatexTable, delimitedToMarkdownTable, looksLikeTabularPaste } from "@/components/markdown/csv-table-convert";
import { readyCore } from "@/lib/rust-core";
import { showToast } from "@/lib/toast";

/** Shown when the browser refuses the clipboard. The native paste still works. */
export const CLIPBOARD_BLOCKED_MESSAGE = "Clipboard blocked; use Ctrl+V";

/**
 * Paste cleanup for the note editor.
 *
 * All the judgement lives in the Rust core (`wf_core::paste`), pure text in
 * and text out. This file is only the wiring: it decides *whether* a given
 * paste is eligible, and turns a cleaned string into a single CodeMirror
 * transaction.
 *
 * One transaction, not several, because that is what makes an automatic
 * rewrite acceptable: one Ctrl+Z takes the whole paste back out, rather than
 * peeling off a rule at a time and leaving the writer somewhere in between.
 * Getting the untouched clipboard in is a separate, deliberate act —
 * Ctrl+Alt+Shift+V, "Paste as plain text". Ctrl+Shift+V pastes a web page or
 * document with its formatting, as Markdown.
 */

/**
 * Pastes larger than this are inserted as they came.
 *
 * The rules scan the text several times and the reader is watching the caret,
 * so there is a size past which a correct answer arrives too late to be the
 * right one. Half a megabyte is far beyond any quotation and well inside a
 * frame at the sizes measured here.
 */
const MAX_CLEANED_PASTE = 500_000;

/** Replaces the current selection with `text` as one undoable step. */
function insertAsOneStep(view: EditorView, text: string): void {
  view.dispatch(
    view.state.changeByRange((range) => ({
      changes: { from: range.from, to: range.to, insert: text },
      range: EditorSelection.cursor(range.from + text.length),
    })),
    { userEvent: "input.paste" },
  );
}

/**
 * Pasting a URL over selected text makes a link of it.
 *
 * CodeMirror's markdown package offers this, and it is why this handler is
 * registered in front of it rather than behind: theirs reads the raw clipboard,
 * so a link built by it kept the campaign tag the cleanup had just been asked
 * to remove. Selecting a paper title and pasting the tracked link you copied
 * from a newsletter is the exact case, and it produced a tracked citation.
 *
 * Each selection range gets its own label, so a multiple selection links every
 * piece rather than the first one.
 */
function insertAsLink(view: EditorView, url: string): boolean {
  // Keyed by start offset because `changeByRange` hands back a range and not
  // its index, and selection ranges are disjoint so a start is unique.
  const labels = new Map<number, string>();
  for (const range of view.state.selection.ranges) {
    if (range.empty) continue;
    const label = readyCore().linkLabel(view.state.sliceDoc(range.from, range.to));
    if (label !== null) labels.set(range.from, label);
  }
  if (labels.size === 0) return false;

  view.dispatch(
    view.state.changeByRange((range) => {
      const label = labels.get(range.from);
      const insert = label === undefined ? url : `[${label}](${url})`;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    }),
    { userEvent: "input.paste" },
  );
  return true;
}

/**
 * The paste handler.
 *
 * Returns false — letting CodeMirror do its own thing — whenever the paste is
 * not eligible: no plain text on the clipboard (a bitmap is not this file's
 * business), the rules are off, the text is enormous, or the caret sits inside
 * a code block or frontmatter, where the pasted text is being *shown* rather
 * than written.
 */
function handlePaste(
  view: EditorView,
  event: ClipboardEvent,
  settings: () => PasteSettings,
  options: Omit<RemotePasteOptions, "settings"> | undefined,
): boolean {
  const clipboard = event.clipboardData;
  if (!clipboard) return false;

  const raw = clipboard.getData("text/plain");
  if (!raw || raw.length > MAX_CLEANED_PASTE) return false;

  const current = settings();
  if (!current.cleanOnPaste) return false;

  const document = view.state.doc.toString();
  if (readyCore().pasteLandsInVerbatimContext(document, view.state.selection.main.from)) return false;

  // Multi-line CSV/TSV pasted directly while writing becomes a Markdown table in
  // one undoable step, with a 1-click "Copy LaTeX" option in the toast.
  if (looksLikeTabularPaste(raw)) {
    const mdTable = delimitedToMarkdownTable(raw);
    if (mdTable) {
      event.preventDefault();
      insertAsOneStep(view, mdTable);
      showToast("Pasted as Markdown table", {
        label: "Copy LaTeX",
        run: () => {
          void navigator.clipboard
            .writeText(delimitedToLatexTable(raw))
            .then(() => showToast("Copied LaTeX table"))
            .catch(() => showToast("Clipboard unavailable"));
        },
      });
      return true;
    }
  }

  const result = readyCore().cleanPastedText(raw, current);

  // A cleaned URL dropped onto selected text becomes a link around it. Done
  // here rather than left to the markdown package, which would wrap the
  // clipboard's own spelling and put the tracker back.
  if (readyCore().isBareUrl(result.text)) {
    if (insertAsLink(view, result.text)) {
      event.preventDefault();
      return true;
    }
  }

  // A URL that needed no cleaning still gets its title read, so the decision to
  // handle the paste here cannot be "did anything change".
  const wantsRemote = options !== undefined && readyCore().isBareUrl(result.text);
  if (!result.changed && !wantsRemote) return false;

  event.preventDefault();
  insertAsOneStep(view, result.text);
  if (wantsRemote && options) {
    // Read back from the document rather than remembered from before it: with
    // several cursors, every earlier insertion has already shifted this one.
    // The caret is left at the end of what was inserted, so the region is the
    // text's length behind it. Only the main range is followed up — a lookup
    // per cursor would be several requests for one keystroke.
    const to = view.state.selection.main.head;
    afterUrlPaste(view, result.text, to - result.text.length, to, {
      settings,
      ...options,
    });
  }
  return true;
}

/**
 * Runs `transform` over the selection, or over the whole document when there is
 * none — "clean this up" with nothing selected means the note, not nothing.
 */
function transformSelection(transform: (text: string) => string): StateCommand {
  return ({ state, dispatch }) => {
    const ranges = state.selection.ranges.filter((range) => !range.empty);
    if (ranges.length === 0) {
      const whole = state.doc.toString();
      const next = transform(whole);
      if (next === whole) return false;
      dispatch(
        state.update({
          changes: { from: 0, to: whole.length, insert: next },
          selection: EditorSelection.cursor(Math.min(state.selection.main.head, next.length)),
          userEvent: "input.cleanup",
        }),
      );
      return true;
    }

    const changes: ChangeSpec[] = [];
    for (const range of ranges) {
      const text = state.sliceDoc(range.from, range.to);
      const next = transform(text);
      if (next !== text) changes.push({ from: range.from, to: range.to, insert: next });
    }
    if (changes.length === 0) return false;
    dispatch(state.update({ changes, userEvent: "input.cleanup" }));
    return true;
  };
}

/** Runs the automatic rules over the selection on demand. */
export function cleanSelection(settings: () => PasteSettings): StateCommand {
  return transformSelection((text) => readyCore().cleanPastedText(text, { ...settings(), cleanOnPaste: true }).text);
}

/**
 * Rejoins terminal output. On demand, never automatic: only the writer knows
 * that the short lines in front of them came from a terminal window rather
 * than from a person who meant them.
 */
export const cleanTerminalSelection: StateCommand = transformSelection(
  (text) =>
    readyCore().cleanWrappedText(text, {
      rejoin: "any",
      bullets: "markdown",
      // `$$` in terminal output is the shell's process id, not maths.
      protectMath: false,
    }).text,
);

/** Repairs text copied out of a PDF. */
export function cleanPdfSelection(options: PdfTextOptions): StateCommand {
  return transformSelection((text) => readyCore().cleanPdfText(text, options).text);
}

/** Moves commas to the chosen side of a closing quote. */
export function moveCommas(placement: CommaPlacement): StateCommand {
  return transformSelection((text) => readyCore().applyCommaPlacement(text, placement).text);
}

/**
 * Turns a tab-separated selection into a Markdown table.
 *
 * The same rule the paste runs, reachable on demand — for the reader who has
 * the automatic version switched off, and for text that arrived some other way.
 */
const selectionToTable: StateCommand = transformSelection(
  (text) => readyCore().tabSeparatedToMarkdownTable(text).text,
);

/** One on-demand cleanup as the "Clean up text" submenu lists it. */
export interface CleanupCommand {
  id: string;
  label: string;
  run: StateCommand;
}

/** The on-demand cleanups, in menu order. Each one runs on the selection, or the whole note. */
export function cleanupCommands(settings: () => PasteSettings): CleanupCommand[] {
  return [
    { id: "clean", label: "Clean up pasted text", run: cleanSelection(settings) },
    { id: "terminal", label: "Rejoin terminal lines", run: cleanTerminalSelection },
    { id: "pdf", label: "Repair text copied from a PDF", run: cleanPdfSelection({ removePageNumbers: false, singleParagraph: false }) },
    { id: "table", label: "Tab-separated to table", run: selectionToTable },
    { id: "commas-inside", label: "Move commas inside quotes", run: moveCommas("inside") },
    { id: "commas-outside", label: "Move commas outside quotes", run: moveCommas("outside") },
  ];
}

/**
 * What "Paste with formatting" inserts. Pure so it is testable without a
 * clipboard: the HTML becomes Markdown, unless there is none, it converts to
 * nothing, or the caret sits where Markdown would be wrong (a code block or
 * math), in which case the plain text goes in as it came.
 */
export function formattedPasteText(
  clip: { html: string | null; plain: string },
  inVerbatim: boolean,
  toMarkdown: (html: string) => string,
): string {
  if (inVerbatim || !clip.html || clip.html.length > MAX_CLEANED_PASTE * 4) return clip.plain;
  const markdown = toMarkdown(clip.html);
  return markdown.trim() ? markdown : clip.plain;
}

/** The clipboard's HTML (if any) and plain text. Empty on no permission. */
async function readClipboard(): Promise<{ html: string | null; plain: string }> {
  const clipboard = navigator.clipboard;
  if (!clipboard) return { html: null, plain: "" };
  try {
    if (typeof clipboard.read === "function") {
      const items = await clipboard.read();
      let html: string | null = null;
      let plain = "";
      for (const item of items) {
        if (html === null && item.types.includes("text/html")) html = await (await item.getType("text/html")).text();
        if (!plain && item.types.includes("text/plain")) plain = await (await item.getType("text/plain")).text();
      }
      return { html, plain };
    }
  } catch {
    // Fall through to plain text: some browsers refuse `read()` but allow `readText()`.
  }
  try {
    return { html: null, plain: await clipboard.readText() };
  } catch {
    showToast(CLIPBOARD_BLOCKED_MESSAGE);
    return { html: null, plain: "" };
  }
}

/** "Paste as plain text": the clipboard exactly as it is, no cleanup. */
export const pastePlainText: Command = (view) => {
  void navigator.clipboard
    ?.readText()
    .then((text) => {
      if (text) insertAsOneStep(view, text);
    })
    .catch(() => {
      // No clipboard permission. Say so, and point at the paste that still works.
      showToast(CLIPBOARD_BLOCKED_MESSAGE);
    });
  return true;
};

/** "Paste with formatting": rich clipboard content as Markdown. */
export const pasteWithFormatting: Command = (view) => {
  void readClipboard().then((clip) => {
    const inVerbatim = readyCore().pasteLandsInVerbatimContext(
      view.state.doc.toString(),
      view.state.selection.main.from,
    );
    // A conversion error (say, HTML over the size cap) falls back to the plain text.
    const toMarkdown = (html: string) => {
      try {
        return readyCore().htmlToMarkdown(html);
      } catch {
        return "";
      }
    };
    const text = formattedPasteText(clip, inVerbatim, toMarkdown);
    if (text) insertAsOneStep(view, text);
  });
  return true;
};

export interface PasteCleanupOptions {
  /**
   * Read through a callback rather than captured, so a settings change reaches
   * editors that are already open without rebuilding them.
   */
  settings: () => PasteSettings;
  /**
   * What to do about a pasted address once it has landed — read its title, or
   * download the picture behind it. Absent in a build that cannot reach the
   * network, in which case a pasted URL is simply a URL.
   */
  remote?: Omit<RemotePasteOptions, "settings">;
}

/** Keys for the on-demand cleanups. */
export function pasteCleanupKeymap(options: PasteCleanupOptions): KeyBinding[] {
  return [
    { key: "Mod-Shift-v", run: pasteWithFormatting, preventDefault: true },
    { key: "Mod-Alt-Shift-v", run: pastePlainText, preventDefault: true },
    { key: "Mod-Alt-c", run: cleanSelection(options.settings), preventDefault: true },
    { key: "Mod-Alt-t", run: cleanTerminalSelection, preventDefault: true },
    {
      key: "Mod-Alt-p",
      run: cleanPdfSelection({ removePageNumbers: false, singleParagraph: false }),
      preventDefault: true,
    },
    {
      // The same repair, plus the two guesses only a person can confirm: that a
      // lone number was a page number, and that the passage was one paragraph.
      key: "Mod-Alt-Shift-p",
      run: cleanPdfSelection({ removePageNumbers: true, singleParagraph: true }),
      preventDefault: true,
    },
    { key: "Mod-Alt-Shift-t", run: selectionToTable, preventDefault: true },
    { key: "Mod-Alt-,", run: moveCommas("inside"), preventDefault: true },
    { key: "Mod-Alt-.", run: moveCommas("outside"), preventDefault: true },
  ];
}

/** The paste interception itself. */
export function pasteCleanup(options: PasteCleanupOptions) {
  return EditorView.domEventHandlers({
    paste: (event, view) => handlePaste(view, event, options.settings, options.remote),
  });
}
