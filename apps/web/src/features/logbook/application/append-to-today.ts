/** "Add to today's log": the text goes below today's entry, or starts one. Written through the logbook, so it lands in the day's log file. */
import type { LogEntry, NewLogEntryInput } from "@weaveforge/core";
import { appendToEntryBody, findEntryForDay, localDayOf } from "./log-draft";

export interface TodaysLog {
  loadEntries(): Promise<readonly LogEntry[]>;
  addLogEntry: { add(input: NewLogEntryInput): Promise<LogEntry> };
  saveEntryBody(id: string, body: string): Promise<LogEntry>;
}

/** "created" when today had no entry, "appended" when it had one, null for blank text (nothing written). */
export async function appendToTodaysLog(log: TodaysLog, text: string, now = new Date()): Promise<"appended" | "created" | null> {
  if (!text.trim()) return null;
  const day = localDayOf(now);
  const today = findEntryForDay(await log.loadEntries(), day);
  if (!today) {
    await log.addLogEntry.add({ body: text, entryDate: day, kind: "daily" });
    return "created";
  }
  await log.saveEntryBody(today.id, appendToEntryBody(today.body, text));
  return "appended";
}
