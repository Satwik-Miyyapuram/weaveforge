/**
 * The experiment id in `/experiments/[id]`. Next hands the segment over still
 * percent-encoded, and `experimentHref` encodes it (a files-mode id is a
 * workspace path with "/"). A malformed escape is kept as typed.
 */
export function experimentIdFromRoute(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
