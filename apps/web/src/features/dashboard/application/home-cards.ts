/** What the Home cards show, worked out from the dashboard stats. */
import type { ChipState } from "./home-header";
import type { AttentionItem, ProgressStat } from "./parts";

export interface StateChip {
  label: string;
  state: ChipState;
}

export interface AttentionRow extends StateChip {
  href: string;
  icon: "flag" | "sparkle";
  /** The word on the row's button. */
  action: string;
}

const OVERDUE = /^Milestone overdue \([^)]*\): (.*)$/;
const DUE = /^Milestone due (\S+): (.*)$/;

/**
 * Needs attention rows: overdue and due milestones, then pending AI
 * suggestions. Unread papers and running experiments are left out because the
 * Reading queue and Progress cards already show them.
 */
export function attentionRows(items: readonly AttentionItem[], suggestions: number): AttentionRow[] {
  const rows: AttentionRow[] = [];
  for (const { label, href } of items) {
    const overdue = OVERDUE.exec(label);
    if (overdue) {
      rows.push({ label: `${overdue[1]} overdue`, href, state: "problem", icon: "flag", action: "Open" });
      continue;
    }
    const due = DUE.exec(label);
    if (due) rows.push({ label: `${due[2]} due ${due[1]}`, href, state: "attention", icon: "flag", action: "Open" });
  }
  if (suggestions > 0) {
    const label = `${suggestions} AI ${suggestions === 1 ? "suggestion" : "suggestions"}`;
    rows.push({ label, href: "/ai-review", state: "attention", icon: "sparkle", action: "Review" });
  }
  return rows;
}

/** The chips under the plan bar: runs, running runs, and how far the report is. */
export function progressChips(stats: {
  experiments: ProgressStat & { running: number };
  report: ProgressStat;
}): StateChip[] {
  const { total, running } = stats.experiments;
  const chips: StateChip[] = [{ label: `${total} ${total === 1 ? "run" : "runs"}`, state: "idle" }];
  if (running > 0) chips.push({ label: `${running} running`, state: "active" });
  chips.push(stats.report.done === 0 ? { label: "No report", state: "attention" } : { label: `Report ${stats.report.pct}%`, state: "done" });
  return chips;
}

/** "Mon 21 Sept" from a yyyy-mm-dd date; anything else comes back as it is. */
export function logDate(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
}
