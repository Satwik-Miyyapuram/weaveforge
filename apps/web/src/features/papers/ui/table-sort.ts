/** The papers table's sort. Stored as one value in the workspace settings; never trusted as-is. */
export type TableSortKey = "title" | "authors" | "year" | "status";
export interface TableSort {
  key: TableSortKey;
  dir: "asc" | "desc";
}

export const DEFAULT_TABLE_SORT: TableSort = { key: "title", dir: "asc" };

const KEYS: readonly TableSortKey[] = ["title", "authors", "year", "status"];

/** Keeps a stored sort only when both parts are known; anything else is the default. */
export function sanitizeTableSort(raw: unknown): TableSort {
  if (typeof raw !== "object" || raw === null) return DEFAULT_TABLE_SORT;
  const { key, dir } = raw as { key?: unknown; dir?: unknown };
  const keyOk = typeof key === "string" && (KEYS as readonly string[]).includes(key);
  const dirOk = dir === "asc" || dir === "desc";
  return keyOk && dirOk ? { key: key as TableSortKey, dir: dir as "asc" | "desc" } : DEFAULT_TABLE_SORT;
}
