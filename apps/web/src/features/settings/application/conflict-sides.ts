/** The two sides of a conflict, named by where each copy lives. */
export type ConflictSide = "ours" | "theirs" | "both";

export const SIDE_LABEL: Record<ConflictSide, string> = {
  ours: "This device",
  theirs: "Workspace folder",
  both: "Both",
};

/** Whether `side` was picked for `key` (a field name or a hunk index). Nothing is pressed until it is. */
export function isPicked<K extends string | number>(
  picks: Partial<Record<K, ConflictSide>>,
  key: K,
  side: ConflictSide,
): boolean {
  return picks[key] === side;
}
