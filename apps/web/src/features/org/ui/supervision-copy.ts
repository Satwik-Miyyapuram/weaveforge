/**
 * The Supervision empty state. Settings → Organization exists only when the
 * deployment has organizations, so the copy names it only then.
 */
export function noStudentsBody(hasOrgs: boolean): string {
  const join = "Students show here when they join your lab with an invite code and pick you as supervisor";
  return hasOrgs ? `${join}, or when you create their account in Settings → Organization.` : `${join}.`;
}
