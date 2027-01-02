export {
  isWizardDone,
  markWizardDone,
  ONBOARDING_WIZARD_KEY,
  OPEN_ONBOARDING_EVENT,
  openOnboardingWizard,
  shouldAutoOpenWizard,
  WIZARD_STEPS,
  type WizardStepId,
  type WizardStepMeta,
} from "./application/wizard-state";
// OnboardingWizard is loaded lazily via next/dynamic in app-shell.tsx; keep it out of this barrel so
// callers importing openOnboardingWizard do not pull the wizard UI into first-load route chunks.
