/**
 * Keyboard and empty-state rules for the explorer tree. Pure: the panel keeps
 * the timer and the focus, these only decide.
 */

/** Keys typed more than this many ms apart start a new type-ahead prefix. */
export const TYPE_AHEAD_RESET_MS = 1000;

/**
 * Adds a typed character to the type-ahead prefix. A pause of a second or more
 * starts the prefix over.
 */
export function nextTypeAheadBuffer(
  buffer: string,
  lastAt: number,
  now: number,
  char: string,
): string {
  return now - lastAt < TYPE_AHEAD_RESET_MS ? buffer + char : char;
}

/**
 * The index of the row a type-ahead prefix lands on, or `null`. A one-letter
 * prefix moves past the focused row, so repeating a letter cycles through the
 * matches. A longer prefix may stay on the focused row when it still matches.
 */
export function typeAheadTarget(
  labels: readonly string[],
  focused: number,
  prefix: string,
): number | null {
  const n = labels.length;
  if (n === 0 || prefix === "") return null;
  const needle = prefix.toLowerCase();
  const first = prefix.length > 1 ? focused : focused + 1;
  for (let step = 0; step < n; step++) {
    const index = (((first + step) % n) + n) % n;
    if (labels[index]!.toLowerCase().startsWith(needle)) return index;
  }
  return null;
}

export type EmptyAction = { kind: "new-note" } | { kind: "create"; title: string };

/**
 * What the empty tree offers. An empty tree offers a new note; a filter that
 * matched nothing offers a note named after the filter. Otherwise nothing.
 */
export function explorerEmptyAction(query: string, visibleRows: number): EmptyAction | null {
  const title = query.trim();
  if (title) return visibleRows === 0 ? { kind: "create", title } : null;
  return visibleRows === 0 ? { kind: "new-note" } : null;
}
