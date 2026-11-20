/**
 * Public API of the org feature module (web half). The app shell and other
 * modules import from here only — never from internal paths. The exception is
 * the profile context: import it from `./ui/profile-provider`, so the screens
 * below stay out of the boot bundle.
 */
export { ProfileProvider, useProfile } from "./ui/profile-provider";
export { OrgPanel } from "./ui/org-screen";
export { OrgSwitcher } from "./ui/org-switcher";
export { SupervisionScreen } from "./ui/supervision-screen";
