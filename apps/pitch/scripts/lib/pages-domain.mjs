/**
 * Validate `PAGES_DOMAIN` as a plain DNS hostname (no scheme, whitespace, port, or path).
 * Empty or whitespace-only values fall back to `www.weaveforge.org`.
 */

export const DEFAULT_PAGES_DOMAIN = "www.weaveforge.org";

const HOSTNAME_RE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/**
 * @param {string | undefined} raw
 * @returns {string}
 */
export function resolvePagesDomain(raw) {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return DEFAULT_PAGES_DOMAIN;
  if (trimmed.length > 253 || !HOSTNAME_RE.test(trimmed)) {
    throw new Error(
      `Invalid PAGES_DOMAIN "${trimmed}": expected a plain hostname like "${DEFAULT_PAGES_DOMAIN}" (no scheme, whitespace, or path).`,
    );
  }
  return trimmed;
}
