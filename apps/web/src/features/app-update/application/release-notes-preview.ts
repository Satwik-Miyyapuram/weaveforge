/** The release notes the update notice shows under "What's new". */
export interface ReleaseNotesPreview {
  lines: string[];
  /** Non-blank lines left out after the first `max`. */
  more: number;
}

/**
 * The first `max` non-blank lines of a release's notes, trimmed, or null when
 * there is nothing to show. Shown as plain text: the notes come from the
 * release feed and are never rendered as HTML.
 */
export function releaseNotesPreview(notes: string | null, max = 8): ReleaseNotesPreview | null {
  const lines = (notes ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length === 0) return null;
  return { lines: lines.slice(0, max), more: Math.max(0, lines.length - max) };
}
