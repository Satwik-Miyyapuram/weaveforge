/**
 * Shared pure export & bibliographic string utilities used across Report,
 * Reading Lists, Papers, Experiments, Relations, and Markdown paste.
 */

const LATEX_ESCAPE_MAP: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "&": "\\&",
  "%": "\\%",
  "$": "\\$",
  "#": "\\#",
  "_": "\\_",
  "{": "\\{",
  "}": "\\}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};

/**
 * Escapes arbitrary plain text for safe inclusion inside a LaTeX tabular cell
 * or prose command argument. Uses a single-pass replacement so replacement
 * sequences like `\textbackslash{}` are never re-escaped, and collapses
 * embedded line breaks so multi-line values cannot break tabular rows.
 */
export function escapeLatexCell(raw: string): string {
  return raw
    .replace(/\r?\n/g, " ")
    .replace(/[\\&%$#_{}~^]/g, (ch) => LATEX_ESCAPE_MAP[ch] ?? ch);
}

/** RFC-4180 CSV cell quoting. */
export function csvCell(raw: string): string {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

/** Strips `doi:` or `https?://(dx.)?doi.org/` prefixes and trims whitespace. */
export function normalizeDoi(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();
}

/** Converts a 1-based collision index to a valid BibTeX alphabetic suffix: 1 -> a, 26 -> z, 27 -> aa. */
export function bibtexCollisionSuffix(index: number): string {
  let n = index;
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

/**
 * Ensures every `@type{key,` entry in a BibTeX string has a unique, lowercase
 * alphanumeric key, disambiguating collisions with base-26 alphabetic suffixes
 * (`a`..`z`, `aa`..`zz`) while checking against all already-emitted keys so
 * pre-existing suffixed keys (e.g. `kingma2014a`) never collide.
 */
export function normalizeBibtexCiteKeys(bibtex: string): string {
  const emitted = new Set<string>();
  const baseCounts = new Map<string, number>();
  return bibtex.replace(/^(@[a-zA-Z]+\{)([^,\s]+)(,)/gm, (_m, head: string, rawKey: string, comma: string) => {
    const clean = rawKey.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "ref";
    let candidate = clean;
    if (emitted.has(candidate)) {
      let n = baseCounts.get(clean) ?? 0;
      do {
        n += 1;
        candidate = `${clean}${bibtexCollisionSuffix(n)}`;
      } while (emitted.has(candidate));
      baseCounts.set(clean, n);
    }
    emitted.add(candidate);
    return `${head}${candidate}${comma}`;
  });
}
