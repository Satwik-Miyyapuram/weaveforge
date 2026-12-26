/**
 * Validates an external link URL (`http:` or `https:` only).
 *
 * Rejects non-HTTP(S) schemes (`javascript:`, `data:`, `file:`, relative paths
 * such as `/reader`), missing hostnames, and embedded credentials
 * (`user:pass@`). Returns the normalized `URL.href`, or `null` when unsafe or
 * malformed.
 */
export function sanitizeExternalHref(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.href;
}
