/**
 * The profile context, for features outside org. Import it from here, not from
 * `./ui/profile-provider` (cross-feature ui imports fail check:solid) and not
 * from the org barrel (it drags OrgPanel, OrgSwitcher and SupervisionScreen into
 * the boot bundle; see app/test/boot-barrel-imports.test.ts, 0.9.6 S2).
 */
export { ProfileProvider, useProfile, useSupervisees } from "./ui/profile-provider";
