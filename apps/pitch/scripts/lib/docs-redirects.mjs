/**
 * Static redirects from the retired in-app docs (/docs/...) to the help site.
 *
 * GitHub Pages cannot send server redirects, so each old URL gets an
 * index.html that redirects in the browser. Only the pages that exist in the
 * help site map to their own page; every other old URL goes to its home.
 */

export const DOCS_ORIGIN = "https://docs.weaveforge.org";

/**
 * @param {string} oldRel  the old route under /docs/, e.g. "using/notes" or "" for /docs/
 * @param {string[]} stems the help site's page names, from docs/using/*.md
 */
export function redirectTarget(oldRel, stems) {
  const match = /^using\/([^/]+)$/.exec(oldRel);
  if (match && stems.includes(match[1])) return `${DOCS_ORIGIN}/${match[1]}.html`;
  return `${DOCS_ORIGIN}/`;
}

/**
 * Browsers that saw the old docs.weaveforge.org -> www.weaveforge.org/docs/
 * redirect keep it as permanent, so going to the same URL lands back here in a
 * loop. The page goes to the target with a query those cached redirects do not
 * match; the link and canonical stay the plain URL.
 */
export function redirectPage(target) {
  if (typeof target !== "string" || /[\u0000-\u001f\u007f]/.test(target)) {
    throw new Error(`redirectPage target must begin with https:// (got ${String(target)})`);
  }
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    throw new Error(`redirectPage target must begin with https:// (got ${target})`);
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error(`redirectPage target must begin with https:// (got ${target})`);
  }
  const escape = (url) =>
    url
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const href = escape(target);
  const goUrl = new URL(parsed.href);
  goUrl.searchParams.set("from", "www");
  const go = goUrl.href;
  const js = JSON.stringify(go).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${escape(go)}">
<link rel="canonical" href="${href}">
<title>Moved to the help site</title>
</head>
<body>
<p>The help has moved to <a href="${href}">${href}</a>.</p>
<script>location.replace(${js});</script>
</body>
</html>
`;
}

/**
 * @param {string[]} oldRels every old route under /docs/
 * @param {string[]} stems
 * @returns {Map<string, string>} path under the export -> page HTML
 */
export function redirectFiles(oldRels, stems) {
  const files = new Map();
  for (const rel of oldRels) {
    const dir = rel === "" ? "docs" : `docs/${rel}`;
    files.set(`${dir}/index.html`, redirectPage(redirectTarget(rel, stems)));
  }
  return files;
}
