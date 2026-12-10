/** The Home header: today's date and the chips that count what needs doing. */

export type ChipState = "problem" | "attention" | "active" | "done" | "idle";

export interface HomeChip {
  label: string;
  state: ChipState;
  href: string;
}

/** "Thursday 10 December". */
export function homeDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

/** One chip per count above zero: overdue milestones, then AI suggestions. */
export function homeChips({ overdue, suggestions }: { overdue: number; suggestions: number }): HomeChip[] {
  const chips: HomeChip[] = [];
  if (overdue > 0) chips.push({ label: `${overdue} overdue`, state: "problem", href: "/plan" });
  if (suggestions > 0) {
    chips.push({ label: `${suggestions} ${suggestions === 1 ? "suggestion" : "suggestions"}`, state: "attention", href: "/ai-review" });
  }
  return chips;
}

/** The overdue milestones among the Needs attention lines. */
export function overdueCount(lines: readonly { label: string }[]): number {
  return lines.filter((l) => l.label.startsWith("Milestone overdue")).length;
}
