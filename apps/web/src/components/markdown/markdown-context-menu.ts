import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { PasteSettings } from "@weaveforge/wasm";

import type { MenuItem } from "@/components/menu";
import { openContextMenu } from "@/components/context-menu-store";
import { setSpellcheck, spellcheckOn } from "./spellcheck";
import { actionsIn, applyMarkdownAction, type FormatAction } from "./markdown-format-commands";
import { cleanupCommands, pastePlainText, pasteWithFormatting } from "./markdown-paste-cleanup";
import { keyLabel } from "./markdown-key-label";
import { linkAt } from "./markdown-link-at";
import { printerFor } from "./markdown-print";

/** Action ids per menu group. The labels and keys come from the Rust core. */
const INLINE_IDS = ["bold", "italic", "underline", "strike", "code", "sup", "sub", "link", "clear"];
const HEADING_IDS = ["normal", "h1", "h2", "h3", "h4", "h5", "h6"];
const LIST_IDS = ["ordered", "bullet", "task", "quote"];

/** What the editor menu needs from the editor, so the item list is testable without a DOM. */
export interface EditorMenuContext {
  hasSelection: boolean;
  readOnly: boolean;
  apply: (action: FormatAction) => void;
  cut: () => void;
  copy: () => void;
  paste: () => void;
  pasteFormatted: () => void;
  pastePlain: () => void;
  selectAll: () => void;
  spellcheck: boolean;
  toggleSpellcheck: () => void;
  /** Prints Mac modifier symbols instead of Ctrl/Alt/Shift. Absent means not a Mac. */
  isMac?: boolean;
  /** The link under the caret, if any. "Copy link" is offered only when there is one. */
  link?: string | null;
  copyLink?: () => void;
  /** The "Clean up text" submenu: the cleanup list, and the runner for one of them by id. */
  cleanups?: readonly { id: string; label: string }[];
  cleanup?: (id: string) => void;
  /** Prints the note; absent in an editor that is not a note, and then there is no Print item. */
  print?: () => void;
}

const SEP = (id: string): MenuItem => ({ id, label: "", kind: "separator" });

/** "Clean up text" submenu, shown with a selection. Empty when the editor has no cleanup list. */
function cleanupItems(ctx: EditorMenuContext): MenuItem[] {
  if (!ctx.cleanups || !ctx.cleanup) return [];
  const run = ctx.cleanup;
  const submenu: MenuItem[] = ctx.cleanups.map((c) => ({ id: c.id, label: c.label, disabled: ctx.readOnly, onSelect: () => run(c.id) }));
  return [{ id: "clean-up", label: "Clean up text", disabled: ctx.readOnly, submenu }];
}

/** "Copy link" for the link under the caret; nothing when the caret is on no link. */
function copyLinkItems(ctx: EditorMenuContext): MenuItem[] {
  if (!ctx.link || !ctx.copyLink) return [];
  return [{ id: "copy-link", label: "Copy link", onSelect: ctx.copyLink }];
}

function asItem(action: FormatAction, ctx: EditorMenuContext): MenuItem {
  return {
    id: action.id,
    label: action.label,
    accelerator: action.accelerator ? keyLabel(action.accelerator, ctx.isMac === true) : undefined,
    disabled: ctx.readOnly,
    onSelect: () => ctx.apply(action),
  };
}

function byId(actions: readonly FormatAction[], id: string): FormatAction {
  const action = actions.find((a) => a.id === id);
  if (!action) throw new Error(`no format action ${id}`);
  return action;
}

/**
 * The editor's right-click menu, as in Google Docs: with text selected it
 * leads with clipboard and inline formats; with only a caret it offers paste
 * and the block formats.
 */
export function editorMenuItems(ctx: EditorMenuContext): MenuItem[] {
  const ro = ctx.readOnly;
  const blocks: MenuItem[] = [
    { id: "headings", label: "Headings", disabled: ro, submenu: actionsIn(HEADING_IDS).map((a) => asItem(a, ctx)) },
    { id: "lists", label: "Lists", disabled: ro, submenu: actionsIn(LIST_IDS).map((a) => asItem(a, ctx)) },
  ];
  const spelling: MenuItem[] = [
    SEP("sep-spell"),
    {
      id: "spellcheck",
      label: "Check spelling",
      kind: "check",
      checked: ctx.spellcheck,
      title: "Shift+right-click a word for spelling fixes",
      onSelect: ctx.toggleSpellcheck,
    },
  ];
  const printing: MenuItem[] = ctx.print
    ? [SEP("sep-print"), { id: "print", label: "Print…", accelerator: "Ctrl+Shift+P", onSelect: ctx.print }]
    : [];
  if (ctx.hasSelection) {
    return [
      { id: "cut", label: "Cut", accelerator: keyLabel("Ctrl+X", ctx.isMac === true), disabled: ro, onSelect: ctx.cut },
      { id: "copy", label: "Copy", accelerator: keyLabel("Ctrl+C", ctx.isMac === true), onSelect: ctx.copy },
      { id: "paste", label: "Paste", accelerator: keyLabel("Ctrl+V", ctx.isMac === true), disabled: ro, onSelect: ctx.paste },
      { id: "paste-formatted", label: "Paste with formatting", accelerator: keyLabel("Ctrl+Shift+V", ctx.isMac === true), disabled: ro, onSelect: ctx.pasteFormatted },
      { id: "paste-plain", label: "Paste as plain text", accelerator: keyLabel("Ctrl+Alt+Shift+V", ctx.isMac === true), disabled: ro, onSelect: ctx.pastePlain },
      ...copyLinkItems(ctx),
      SEP("sep-clip"),
      ...actionsIn(INLINE_IDS).map((a) => asItem(a, ctx)),
      SEP("sep-inline"),
      ...cleanupItems(ctx),
      ...blocks,
      ...spelling,
      ...printing,
    ];
  }
  return [
    { id: "paste", label: "Paste", accelerator: keyLabel("Ctrl+V", ctx.isMac === true), disabled: ro, onSelect: ctx.paste },
    { id: "paste-formatted", label: "Paste with formatting", accelerator: keyLabel("Ctrl+Shift+V", ctx.isMac === true), disabled: ro, onSelect: ctx.pasteFormatted },
    { id: "paste-plain", label: "Paste as plain text", accelerator: keyLabel("Ctrl+Alt+Shift+V", ctx.isMac === true), disabled: ro, onSelect: ctx.pastePlain },
    { id: "select-all", label: "Select all", accelerator: keyLabel("Ctrl+A", ctx.isMac === true), onSelect: ctx.selectAll },
    ...copyLinkItems(ctx),
    SEP("sep-clip"),
    ...blocks,
    asItem(byId(actionsIn(INLINE_IDS), "link"), ctx),
    ...spelling,
    ...printing,
  ];
}

function selectedText(view: EditorView): string {
  return view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join("\n");
}

/** The menu's context for a live editor. Clipboard goes through `navigator.clipboard`. */
function liveContext(view: EditorView, settings: () => PasteSettings): EditorMenuContext {
  const readOnly = view.state.readOnly || !view.state.facet(EditorView.editable);
  const after = () => view.focus();
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const link = linkAt(line.text, head - line.from);
  const printer = printerFor(view.state);
  return {
    hasSelection: view.state.selection.ranges.some((r) => !r.empty),
    readOnly,
    isMac: /Mac|iPhone|iPad/.test(navigator.platform),
    link,
    copyLink: () => {
      if (link) void navigator.clipboard?.writeText(link).catch(() => undefined);
      after();
    },
    cleanups: cleanupCommands(settings).map(({ id, label }) => ({ id, label })),
    cleanup: (id) => {
      const command = cleanupCommands(settings).find((c) => c.id === id);
      if (command) command.run({ state: view.state, dispatch: view.dispatch });
      after();
    },
    apply: (action) => {
      applyMarkdownAction(view, action.id);
      after();
    },
    copy: () => {
      void navigator.clipboard?.writeText(selectedText(view)).catch(() => undefined);
      after();
    },
    cut: () => {
      const text = selectedText(view);
      void navigator.clipboard
        ?.writeText(text)
        .then(() => view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" }))
        .catch(() => undefined);
      after();
    },
    paste: () => {
      void navigator.clipboard
        ?.readText()
        .then((text) => {
          if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
        })
        .catch(() => undefined);
      after();
    },
    pasteFormatted: () => {
      pasteWithFormatting(view);
      after();
    },
    pastePlain: () => {
      pastePlainText(view);
      after();
    },
    selectAll: () => {
      view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
      after();
    },
    spellcheck: spellcheckOn(),
    toggleSpellcheck: () => {
      setSpellcheck(!spellcheckOn());
      after();
    },
    print: printer ? () => printer(view.state.doc.toString()) : undefined,
  };
}

/** Shift+right-click keeps the system menu, which lists spelling fixes. */
export function opensAppMenu(event: { shiftKey: boolean }): boolean {
  return !event.shiftKey;
}

/**
 * Right-click in the editor opens the app's menu. A click outside the
 * selection moves the caret there first, so the menu acts where you clicked.
 * With Shift held the event is left to the browser.
 */
export const markdownContextMenu = (settings: () => PasteSettings) => EditorView.domEventHandlers({
  contextmenu(event, view) {
    if (!opensAppMenu(event)) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos !== null && !view.state.selection.ranges.some((r) => r.from <= pos && pos <= r.to)) {
      view.dispatch({ selection: EditorSelection.cursor(pos) });
    }
    openContextMenu(event, editorMenuItems(liveContext(view, settings)));
    return true;
  },
});
