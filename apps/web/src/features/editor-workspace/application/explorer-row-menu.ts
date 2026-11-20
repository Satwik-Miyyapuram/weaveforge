/**
 * Which items the explorer's right-click menu offers on a row. Pure, so the
 * file-or-folder choice is tested without a DOM. The panel maps each id to its
 * label and callback.
 */
export type RowMenuId =
  | "open"
  | "open-split"
  | "rename"
  | "new-note-here"
  | "duplicate"
  | "move-to-top"
  | "copy-link"
  | "copy-path"
  | "delete";

export interface RowMenuFacts {
  /** A document row (a note, a paper, a page), not a folder. */
  document: boolean;
  /** The row can be renamed in place. */
  renamable: boolean;
  /** A note can be created inside this row. */
  canCreateNote: boolean;
  /** The screen can open a document beside the focused pane. */
  splittable?: boolean;
  /** The row is a note the screen can copy. */
  duplicable?: boolean;
  /** The row sits inside another document and can move to the top of its section. */
  nested?: boolean;
  /** The row is a note with nothing under it, which the screen can delete. */
  deletable?: boolean;
}

export function rowMenuIds(facts: RowMenuFacts): RowMenuId[] {
  const ids: RowMenuId[] = [];
  if (facts.document) ids.push("open");
  if (facts.document && facts.splittable) ids.push("open-split");
  if (facts.renamable) ids.push("rename");
  if (facts.canCreateNote) ids.push("new-note-here");
  if (facts.document && facts.duplicable) ids.push("duplicate");
  if (facts.nested) ids.push("move-to-top");
  if (facts.document) ids.push("copy-link");
  ids.push("copy-path");
  if (facts.deletable) ids.push("delete");
  return ids;
}
