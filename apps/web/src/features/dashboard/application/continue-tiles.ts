import type { ChipState } from "./home-header";
import type { OpenedItem } from "./recent-opened";

const DAY_MS = 24 * 60 * 60 * 1000;

function dayStart(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** The chip on a Continue tile: what was going on with the item. */
export function continueChip(item: OpenedItem, now: Date = new Date()): { label: string; state: ChipState } {
  if (item.kind === "paper") return { label: "Reading", state: "active" };
  if (item.kind === "experiment") return { label: "Run", state: "active" };
  const days = Math.round((dayStart(now) - dayStart(new Date(item.at))) / DAY_MS);
  const label = days <= 0 ? "Edited today" : days === 1 ? "Edited yesterday" : `Edited ${days} days ago`;
  return { label, state: "idle" };
}
