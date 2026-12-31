/** Device-local flag set once the user completes or skips the setup wizard. */
export const ONBOARDING_WIZARD_KEY = "thesis.onboarding.wizardDone";

/** Custom window event that opens the setup wizard from anywhere in the app. */
export const OPEN_ONBOARDING_EVENT = "wf:open-onboarding";

export type WizardStepId = "appearance" | "project" | "integrations" | "shortcuts";

export interface WizardStepMeta {
  id: WizardStepId;
  label: string;
  title: string;
  subtitle: string;
}

export const WIZARD_STEPS: readonly WizardStepMeta[] = [
  {
    id: "appearance",
    label: "Look",
    title: "Make WeaveForge yours",
    subtitle: "Pick a theme and surface style — changes apply live behind this window.",
  },
  {
    id: "project",
    label: "Workspace",
    title: "Set up your first project",
    subtitle: "A project keeps your notes, handwriting, PDFs, papers, experiments, and writing in one folder.",
  },
  {
    id: "integrations",
    label: "Connect",
    title: "Connect your tools (optional)",
    subtitle: "Everything works offline out of the box. Connect Zotero, Obsidian plugins, or local AI whenever you want.",
  },
  {
    id: "shortcuts",
    label: "Ready",
    title: "You're ready to go",
    subtitle: "A few shortcuts to move fast across your workspace.",
  },
] as const;

/** Whether the user has already finished or skipped the setup wizard on this device. */
export function isWizardDone(
  storage: Pick<Storage, "getItem"> | null | undefined = safeLocalStorage(),
): boolean {
  try {
    return storage?.getItem(ONBOARDING_WIZARD_KEY) === "1";
  } catch {
    return false;
  }
}

/** Marks the setup wizard as finished on this device. */
export function markWizardDone(
  storage: Pick<Storage, "setItem"> | null | undefined = safeLocalStorage(),
): void {
  try {
    storage?.setItem(ONBOARDING_WIZARD_KEY, "1");
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Auto-opens the setup wizard on first run for real users (desktop, web, mobile)
 * while staying out of the way of the read-only docs demo and automated browser tests.
 */
export function shouldAutoOpenWizard(opts: {
  done: boolean;
  isDocsDemo: boolean;
  isWebDriver: boolean;
}): boolean {
  return !opts.done && !opts.isDocsDemo && !opts.isWebDriver;
}

/** Opens the setup wizard modal from any screen (Home, Projects, Settings). */
export function openOnboardingWizard(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPEN_ONBOARDING_EVENT));
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}
