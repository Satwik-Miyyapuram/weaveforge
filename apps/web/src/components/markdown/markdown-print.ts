import { Facet, type EditorState, type Extension } from "@codemirror/state";
import { keymap, type EditorView, type KeyBinding } from "@codemirror/view";

import { readyCore } from "@/lib/rust-core";
import { renderMarkdownPlain } from "./markdown";

/** Sends a note's markdown to the printer. */
export type NotePrinter = (markdown: string) => void;

/** Set only on a note's editor; fields, logbook entries and canvas cards have none. */
const notePrinter = Facet.define<NotePrinter, NotePrinter | undefined>({ combine: (values) => values[0] });

export function printerFor(state: EditorState): NotePrinter | undefined {
  return state.facet(notePrinter);
}

/** Prints the note in this editor. False where the editor is not a note, so the key falls through. */
export function printEditorNote(view: EditorView): boolean {
  const print = printerFor(view.state);
  if (!print) return false;
  print(view.state.doc.toString());
  return true;
}

export const notePrintBindings: readonly KeyBinding[] = [{ key: "Mod-Shift-p", run: printEditorNote }];

/** Ctrl+Shift+P and right-click "Print…" in a note's editor. */
export function notePrint(print: NotePrinter = printNote): Extension {
  return [notePrinter.of(print), keymap.of(notePrintBindings)];
}

const HEADING = /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/m;

function noteTitle(markdown: string): string {
  return markdown.match(HEADING)?.[1]?.trim() || "Note";
}

// No fixed heights, hidden overflow or positioned boxes: the note flows onto
// as many A4 sheets as it needs.
const PRINT_CSS = [
  "@page { size: A4; margin: 18mm 16mm; }",
  "html, body { margin: 0; background: #fff; color: #111; }",
  "body { font: 11pt/1.5 system-ui, -apple-system, \"Segoe UI\", sans-serif; }",
  "h1, h2, h3, h4, h5, h6 { line-height: 1.25; break-after: avoid; }",
  "img { max-width: 100%; break-inside: avoid; }",
  "pre, blockquote, table, figure { break-inside: avoid; }",
  "pre { white-space: pre-wrap; overflow-wrap: anywhere; background: #f5f5f5; padding: 8px; border-radius: 4px; font: 9.5pt/1.4 ui-monospace, Consolas, monospace; }",
  "code { font-family: ui-monospace, Consolas, monospace; }",
  "table { border-collapse: collapse; }",
  "th, td { border: 1px solid #ccc; padding: 4px 6px; }",
  "blockquote { margin: 0; padding-left: 12px; border-left: 3px solid #ccc; color: #444; }",
  "a { color: inherit; }",
].join("\n");

/** The note as a light, A4 print document: what the note shows, rendered. */
export function notePrintDocument(markdown: string): string {
  const title = readyCore().escapeHtml(noteTitle(markdown));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${PRINT_CSS}</style></head><body><main class="note-print">${renderMarkdownPlain(markdown)}</main></body></html>`;
}

/** Prints from a hidden frame of its own, so only this note goes to the printer. */
export function printNote(markdown: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none";
  frame.srcdoc = notePrintDocument(markdown);
  frame.addEventListener("load", () => {
    const win = frame.contentWindow;
    if (!win) return frame.remove();
    win.addEventListener("afterprint", () => frame.remove(), { once: true });
    win.focus();
    win.print();
  });
  document.body.appendChild(frame);
}
