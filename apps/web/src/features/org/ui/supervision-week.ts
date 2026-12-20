/** The supervision overview's week: Monday to Friday, each student's logs and check-ins on their day. */
import type { LogKind } from "@weaveforge/core";
import { localIsoDate } from "@weaveforge/core";

export interface WeekDay {
  iso: string;
  label: string;
  today: boolean;
}

export interface WeekMark {
  label: string;
  tone: "log" | "checkin";
}

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;

/** Monday to Friday of today's week; on a weekend, the week just past. */
export function weekDays(now: Date): WeekDay[] {
  const today = localIsoDate(now);
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return DAY_NAMES.map((name, i) => {
    const day = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const iso = localIsoDate(day);
    return { iso, label: `${name} ${day.getDate()}`, today: iso === today };
  });
}

/** Each of the given days that has a log entry or a check-in, with one mark per kind. */
export function weekMarks(
  logs: readonly { entryDate: string; kind: LogKind }[],
  checkIns: readonly { publishedAt: string }[],
  days: readonly string[],
): Map<string, WeekMark[]> {
  const counts = new Map<string, Map<string, number>>();
  const add = (day: string, label: string) => {
    if (!days.includes(day)) return;
    const byLabel = counts.get(day) ?? new Map<string, number>();
    byLabel.set(label, (byLabel.get(label) ?? 0) + 1);
    counts.set(day, byLabel);
  };
  for (const l of logs) add(l.entryDate, l.kind === "weekly" ? "Weekly log" : "Log");
  for (const c of checkIns) add(localIsoDate(new Date(c.publishedAt)), "Check-in");
  const marks = new Map<string, WeekMark[]>();
  for (const [day, byLabel] of counts) {
    marks.set(
      day,
      [...byLabel].map(([label, n]) => ({
        label: n > 1 ? `${label} ×${n}` : label,
        tone: label === "Check-in" ? "checkin" : "log",
      })),
    );
  }
  return marks;
}

/** Check-ins published in the seven days up to now, newest first. */
export function recentCheckIns<T extends { publishedAt: string }>(checkIns: readonly T[], now: Date): T[] {
  const since = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  return checkIns
    .filter((c) => {
      const t = Date.parse(c.publishedAt);
      return t >= since && t <= now.getTime();
    })
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}
