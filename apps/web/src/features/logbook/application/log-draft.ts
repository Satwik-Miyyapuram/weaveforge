import type { LogEntry, LogKind } from "@weaveforge/core";

/** The unsent new-entry draft: kept per project so a closed modal does not lose it. */
export interface LogDraft {
  body: string;
  kind: LogKind;
}

export const EMPTY_LOG_DRAFT: LogDraft = { body: "", kind: "daily" };

/** Local calendar date as yyyy-mm-dd: the day an entry is "about" for the user. */
export function localDayOf(now: Date): string {
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${mm}-${dd}`;
}

/** The entry for `day`, or the newest one when a day has several; undefined when none. */
export function findEntryForDay<T extends Pick<LogEntry, "entryDate" | "createdAt">>(
  entries: readonly T[],
  day: string,
): T | undefined {
  let best: T | undefined;
  for (const entry of entries) {
    if (entry.entryDate !== day) continue;
    if (!best || entry.createdAt > best.createdAt) best = entry;
  }
  return best;
}

/** The existing body with the new text added below it, separated by a blank line. */
export function appendToEntryBody(existing: string, addition: string): string {
  return existing.trim() ? `${existing.trimEnd()}\n\n${addition}` : addition;
}

/** The parts of the logbook a save needs. */
export interface LogDraftStore<E extends LogEntry = LogEntry> {
  loadEntries(): Promise<readonly E[]>;
  update(id: string, patch: { body: string; kind: LogKind }): Promise<E>;
  add(draft: LogDraft): Promise<E>;
}

/**
 * Saves the draft: appended to `day`'s entry when `append` is set and one exists,
 * else as a new entry. The entry is read again here, so an edit made since the
 * form opened (another window, an external editor) is kept, not overwritten.
 */
export async function saveLogDraft<E extends LogEntry>(
  store: LogDraftStore<E>,
  draft: LogDraft,
  day: string,
  append: boolean,
): Promise<{ entry: E; appended: boolean }> {
  const target = append ? findEntryForDay(await store.loadEntries(), day) : undefined;
  if (!target) return { entry: await store.add(draft), appended: false };
  const entry = await store.update(target.id, {
    body: appendToEntryBody(target.body, draft.body),
    kind: target.kind,
  });
  return { entry, appended: true };
}
