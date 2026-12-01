/** How long "Later" keeps the GitHub reauth card away. */
export const SNOOZE_MS = 24 * 60 * 60 * 1000;

/** The time a snooze started now runs until. */
export function snoozeUntil(now: number): number {
  return now + SNOOZE_MS;
}

/** True while `now` is before the snooze's end; 0 or nothing stored is not snoozed. */
export function isSnoozed(now: number, until: number | undefined): boolean {
  return typeof until === "number" && until > 0 && now < until;
}
