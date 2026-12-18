/**
 * A readable id for a folder record, such as an AI proposal or audit file:
 * its time, then a short random tail so two made in one millisecond differ
 * (`2026-12-18T10-22-33-123Z-a1b2c3d4`). It sorts by time and names a file with no uuid.
 */
export function timeId(now: Date = new Date()): string {
  const tail = [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${now.toISOString().replace(/[:.]/g, "-")}-${tail}`;
}
