import type { Experiment, Milestone, Paper } from "@weaveforge/core";

/** The milestone the plan is heading for: the first open one in due order. */
export function nextMilestone(ordered: readonly Milestone[]): Milestone | undefined {
  return ordered.find((m) => m.status !== "done");
}

/**
 * How many of a milestone's dependencies are cleared: a milestone or experiment
 * that is done, a paper that is read. An external need has no status, so it
 * counts as open until the milestone itself is done. Null when it waits on nothing.
 */
export function depsProgress(
  m: Milestone,
  milestones: readonly Milestone[],
  experiments: readonly Experiment[],
  papers: readonly Paper[],
): { done: number; total: number } | null {
  if (m.dependencies.length === 0) return null;
  const cleared = (d: Milestone["dependencies"][number]) => {
    if (d.kind === "milestone") return milestones.some((x) => x.id === d.refId && x.status === "done");
    if (d.kind === "experiment") return experiments.some((x) => x.id === d.refId && x.status === "done");
    if (d.kind === "paper") return papers.some((x) => x.id === d.refId && x.status === "read");
    return false;
  };
  return { done: m.dependencies.filter(cleared).length, total: m.dependencies.length };
}

/** "Next · In 6 days": the chip on the next milestone, from its days left. */
export function nextChip(days: number | null): string {
  if (days == null) return "Next";
  if (days === 0) return "Next · Today";
  if (days === 1) return "Next · Tomorrow";
  if (days > 1) return `Next · In ${days} days`;
  return `Next · ${-days} day${days === -1 ? "" : "s"} overdue`;
}

/** A YYYY-MM-DD date as a local calendar day, or null when it is not one. */
function localDay(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** "14 Oct": the date at the start of a plan row. */
export function shortDate(iso: string): string {
  return localDay(iso)?.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) ?? iso;
}

/** "Friday 18 December": the date beside the next milestone's chip. */
export function longDate(iso: string): string {
  return localDay(iso)?.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }) ?? iso;
}
