import type { WorkspaceCommand } from "./parts";

/**
 * Quick open prefixes (N21): `#` lists notes by tag, `@` the headings of the
 * document on screen, `>` workspace commands. Anything else is the file search.
 */
export type QuickOpenMode = "files" | "tags" | "headings" | "commands";

const PREFIX: Record<string, Exclude<QuickOpenMode, "files">> = {
  "#": "tags",
  "@": "headings",
  ">": "commands",
};

/** The mode a query asks for, and the text after its prefix. */
export function quickOpenMode(raw: string): { mode: QuickOpenMode; term: string } {
  const mode = PREFIX[raw.charAt(0)];
  return mode ? { mode, term: raw.slice(1).trim() } : { mode: "files", term: raw };
}

/** One row of a prefixed list. `match` is the text the query is tested against. */
export interface QuickOpenItem {
  key: string;
  label: string;
  detail?: string;
  match: string;
}

/** Case-insensitive substring matches; ones that start with the term come first. */
export function filterItems<T extends QuickOpenItem>(items: readonly T[], term: string): T[] {
  const needle = term.toLowerCase();
  if (!needle) return [...items];
  const starts: T[] = [];
  const contains: T[] = [];
  for (const item of items) {
    const hay = item.match.toLowerCase();
    if (hay.startsWith(needle)) starts.push(item);
    else if (hay.includes(needle)) contains.push(item);
  }
  return [...starts, ...contains];
}

/** One row per tag a note carries, sorted by tag, then note order. */
export function tagItems(
  docs: readonly { key: string; title: string; tags: readonly string[] }[],
): (QuickOpenItem & { docKey: string })[] {
  const rows = docs.flatMap((doc) =>
    [...new Set(doc.tags)].map((tag) => ({
      key: `${tag}\u0000${doc.key}`,
      label: doc.title,
      detail: `#${tag}`,
      match: tag,
      docKey: doc.key,
    })),
  );
  // Stable sort: notes keep their order under each tag.
  return rows.sort((a, b) => (a.match < b.match ? -1 : a.match > b.match ? 1 : 0));
}

/** The outline's headings, in document order, each keeping its node for the jump. */
export function headingItems<N extends { key: string; label: string }>(
  nodes: readonly N[],
): (QuickOpenItem & { node: N })[] {
  return nodes.map((node) => ({ key: node.key, label: node.label, match: node.label, node }));
}

/**
 * The commands `>` offers. The palette itself, and the chords another screen
 * owns (command palette, workspace search, sidebar), are left out.
 */
/** A workspace command this screen runs itself; the other three belong to other screens. */
export type ScreenCommand = Exclude<WorkspaceCommand, "command-palette" | "workspace-search" | "toggle-sidebar">;

export const PALETTE_COMMANDS: readonly { command: ScreenCommand; label: string }[] = [
  { command: "new-note", label: "New note" },
  { command: "duplicate-note", label: "Duplicate note" },
  { command: "rename-doc", label: "Rename document" },
  { command: "reopen-tab", label: "Reopen closed tab" },
  { command: "close-tab", label: "Close tab" },
  { command: "split-right", label: "Split right" },
  { command: "toggle-mode", label: "Toggle preview" },
  { command: "next-tab", label: "Next tab" },
  { command: "previous-tab", label: "Previous tab" },
  { command: "toggle-explorer", label: "Hide / show explorer" },
  { command: "toggle-focus", label: "Focus: document only" },
  { command: "show-shortcuts", label: "Keyboard shortcuts" },
];
