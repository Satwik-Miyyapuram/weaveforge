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

/**
 * The month the calendar opens on: the latest one up to `now` that has an
 * entry, else the current month. `dayKeys` are yyyy-mm-dd, in any order.
 */
export function calendarStartMonth(dayKeys: readonly string[], now: Date): Date {
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const latest = dayKeys.map((d) => d.slice(0, 7)).filter((m) => m <= current).sort().pop();
  if (!latest) return new Date(now.getFullYear(), now.getMonth(), 1);
  return new Date(Number(latest.slice(0, 4)), Number(latest.slice(5, 7)) - 1, 1);
}
