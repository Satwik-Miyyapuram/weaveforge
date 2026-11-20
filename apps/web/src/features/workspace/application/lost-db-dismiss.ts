/** What is stored when the lost-database notice is dismissed: the app version it was dismissed in. */
export function dismissedFor(version: string | null): string {
  return version ?? "unknown";
}

/** Whether the notice stays hidden for this app version. A newer version shows it again. */
export function isDismissedFor(dismissed: string | null, version: string | null): boolean {
  return dismissed !== null && dismissed === dismissedFor(version);
}
