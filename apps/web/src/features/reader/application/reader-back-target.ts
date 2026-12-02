/**
 * The `from=` search param the reader's Back button returns to. Only an in-app
 * path is honoured: a leading "/", not "//" or "/\" (browsers read those as a
 * host), and no control characters. Anything else gives null, so the caller
 * falls back to its own target.
 */
export function safeReaderBackHref(from: string | null | undefined): string | null {
  if (!from || !from.startsWith("/")) return null;
  if (from.startsWith("//") || from.startsWith("/\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(from)) return null;
  return from;
}
