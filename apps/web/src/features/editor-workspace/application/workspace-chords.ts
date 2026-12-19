import { readyCore } from "@/lib/rust-core";

/**
 * Workspace shortcuts, as a lookup rather than a pile of `if`s in the screen.
 *
 * Kept pure and dependency-free (only `readyCore`) so the global app shell can
 * bind `toggle-sidebar` without pulling the workspace or Overleaf graph into
 * every route's first-load JS.
 *
 * A shortcut must not fire while the user is typing into the quick-open box,
 * `Ctrl-W` has to be claimed before the host window reads it as "close tab",
 * and Cmd is the modifier on macOS where Ctrl is not.
 */
export type WorkspaceCommand =
  | "quick-open"
  | "split-right"
  | "close-tab"
  | "next-tab"
  | "previous-tab"
  | "toggle-mode"
  | "new-note"
  | "toggle-explorer"
  | "toggle-focus"
  | "show-shortcuts"
  | "reopen-tab"
  | "rename-doc"
  | "toggle-sidebar"
  | "duplicate-note"
  | "command-palette"
  | "workspace-search"
  | TabNumberCommand;

/** `⌘1`–`⌘8` pick a tab by position and `⌘9` the last one, as a browser does. */
export type TabNumberCommand = `tab-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8}` | "last-tab";

export interface KeyChord {
  key: string;
  /** The physical key. Digits are read from here, since AZERTY types them as symbols. */
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

/**
 * The command a chord means, or `null`. The rule is in Rust
 * (`wf-core` `editor_workspace::keybindings`), so web and tests agree on it.
 *
 * `Ctrl` and `Cmd` are the same modifier: a mac keyboard sends Cmd, a PC
 * keyboard sends Ctrl, and both mean "the modifier" to the person pressing it.
 *
 * `tabCount` is how many tabs the focused pane has. A tab-number chord with no
 * tab behind it is not claimed, so the browser keeps it (its own tab switch).
 */
export function commandForChord(chord: KeyChord, tabCount = Number.POSITIVE_INFINITY): WorkspaceCommand | null {
  return readyCore().commandForChord(chord, tabCount) as WorkspaceCommand | null;
}

/**
 * Whether a shortcut should be ignored because the user is typing.
 *
 * The editor itself is an exception: CodeMirror is a text surface, but the
 * whole point of `Ctrl-W` in an editor shell is closing the document you are
 * editing, so only genuine form fields swallow the chord. That is why this
 * is not `isEditableReaderTarget` (Rust `is_editable_reader_target`), which counts
 * contenteditable as owning its keys.
 */
export function isTypingTarget(target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  if (!target) return false;
  return readyCore().isTypingTarget(target.tagName ?? null, !!target.isContentEditable);
}
