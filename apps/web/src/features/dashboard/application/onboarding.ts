import type { DashboardStats } from "./parts";

/** Device-local flag set when a user dismisses the Home getting-started checklist. */
export const ONBOARDING_DISMISSED_KEY = "thesis.onboarding.dismissed";

export type OnboardingStepId = "paper" | "note" | "log" | "customize";

export interface OnboardingStep {
  id: OnboardingStepId;
  title: string;
  done: boolean;
  /** NavIcon name for the tile. */
  icon: string;
  /** Label shown on the status chip. */
  chip: string;
}

/** Whether the user has dismissed the getting-started card on this device. */
export function isOnboardingDismissed(storage: Pick<Storage, "getItem"> | null | undefined = safeLocalStorage()): boolean {
  try {
    return storage?.getItem(ONBOARDING_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Permanently dismisses the getting-started card on this device. */
export function dismissOnboarding(storage: Pick<Storage, "setItem"> | null | undefined = safeLocalStorage()): void {
  try {
    storage?.setItem(ONBOARDING_DISMISSED_KEY, "1");
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/** Derives the four first-run onboarding steps from live project stats. */
export function buildOnboardingSteps(stats: DashboardStats): OnboardingStep[] {
  const hasPaper = stats.reading.total > 0 || stats.library.papers > 0;
  const hasWriting = stats.report.total > 0 || stats.library.lists > 0;
  const hasActivity = stats.experiments.total > 0 || stats.recentLog.length > 0;
  return [
    {
      id: "paper",
      title: "Add a paper or PDF",
      done: hasPaper,
      icon: "book",
      chip: hasPaper ? "Done" : "Start",
    },
    {
      id: "note",
      title: "Write or handwrite a note",
      done: hasWriting,
      icon: "notes",
      chip: hasWriting ? "Done" : "Start",
    },
    {
      id: "log",
      title: "Log a run or daily entry",
      done: hasActivity,
      icon: "flask",
      chip: hasActivity ? "Done" : "Start",
    },
    {
      id: "customize",
      title: "Themes, plugins & local MCP",
      done: false,
      icon: "settings",
      chip: "Optional",
    },
  ];
}

/**
 * Shows the checklist on fresh projects until dismissed or all three core
 * workspace steps (papers, notes/writing, and experiments/logs) are populated.
 */
export function shouldShowOnboarding(stats: DashboardStats, dismissed: boolean): boolean {
  if (dismissed) return false;
  const steps = buildOnboardingSteps(stats);
  const coreDone = steps.filter((s) => s.id !== "customize").every((s) => s.done);
  return !coreDone;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}
