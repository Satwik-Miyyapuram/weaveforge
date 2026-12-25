/**
 * Build a URL under the configured app origin without dropping the slash
 * between host and path (e.g. `https://app.weaveforge.org` + `papers` ->
 * `https://app.weaveforge.org/papers`, `/` + `papers` -> `/papers`).
 *
 * @param {string} appUrl
 * @param {string} path
 * @returns {string}
 */
export function appHref(appUrl, path) {
  const cleanPath = String(path).replace(/^\/+/, "");
  const rawBase = String(appUrl || "/");
  const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
  if (/^https?:\/\//i.test(base)) {
    return new URL(cleanPath, base).toString();
  }
  return `${base}${cleanPath}`;
}
