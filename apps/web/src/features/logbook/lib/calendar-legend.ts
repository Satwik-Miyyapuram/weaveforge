import type { LogKind } from "@weaveforge/core";

export type CalendarMark = "daily" | "weekly" | "both" | "today";

/**
 * The marks the shown month actually draws, in legend order: a kind only when
 * some day this month wears it, "both" for a day with both kinds, and "today"
 * only on the current month.
 */
export function calendarLegend(
  kindsByDay: ReadonlyMap<string, ReadonlySet<LogKind>>,
  monthKey: string,
  isCurrent: boolean,
): CalendarMark[] {
  const seen = new Set<CalendarMark>();
  for (const [ymd, kinds] of kindsByDay) {
    if (!ymd.startsWith(monthKey)) continue;
    seen.add(kinds.size > 1 ? "both" : kinds.has("weekly") ? "weekly" : "daily");
  }
  if (isCurrent) seen.add("today");
  return (["daily", "weekly", "both", "today"] as const).filter((m) => seen.has(m));
}
