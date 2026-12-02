/** What the reader remembers per paper: where it was, and how it was zoomed. */

export type StoredFitMode = "width" | "page" | "custom";

export interface StoredReaderView {
  page: number;
  fit: StoredFitMode;
  scale: number;
}

/** localStorage key for one paper's last page and zoom. */
export function readerViewKey(paperId: string): string {
  return `reader.view.${paperId}`;
}

/** A 1-based page clamped into 1..numPages; 1 when the count is not known yet. */
export function clampReaderPage(page: number, numPages: number): number {
  const last = Math.max(1, Math.floor(numPages) || 1);
  if (!Number.isFinite(page)) return 1;
  return Math.min(last, Math.max(1, Math.round(page)));
}

/** A stored view read back from storage, or null when anything is off. */
export function parseStoredReaderView(value: unknown): StoredReaderView | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const { page, fit, scale } = v;
  if (fit !== "width" && fit !== "page" && fit !== "custom") return null;
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1) return null;
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) return null;
  return { page, fit, scale };
}
