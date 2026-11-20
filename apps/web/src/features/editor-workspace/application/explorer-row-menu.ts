/**
 * Which items the explorer's right-click menu offers on a row. Pure, so the
 * file-or-folder choice is tested without a DOM. The panel maps each id to its
 * label and callback.
 */
export type RowMenuId = "open" | "rename" | "new-note-here" | "copy-link" | "copy-path";

export interface RowMenuFacts {
  /** A document row (a note, a paper, a page), not a folder. */
  document: boolean;
  /** The row can be renamed in place. */
  renamable: boolean;
  /** A note can be created inside this row. */
  canCreateNote: boolean;
}

export function rowMenuIds(facts: RowMenuFacts): RowMenuId[] {
  const ids: RowMenuId[] = [];
  if (facts.document) ids.push("open");
  if (facts.renamable) ids.push("rename");
  if (facts.canCreateNote) ids.push("new-note-here");
  if (facts.document) ids.push("copy-link");
  ids.push("copy-path");
  return ids;
}
