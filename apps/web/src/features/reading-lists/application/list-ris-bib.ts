import type { Paper } from "@weaveforge/core";

/** Exports a list of papers to standard RIS format (Zotero / EndNote / Mendeley). */
export function papersToRis(papers: readonly Paper[]): string {
  return papers
    .map((p) => {
      const lines: string[] = ["TY  - JOUR", `TI  - ${p.title}`];
      for (const author of p.authors) {
        if (author.trim()) lines.push(`AU  - ${author.trim()}`);
      }
      if (p.year) lines.push(`PY  - ${p.year}`);
      if (p.venue) lines.push(`JO  - ${p.venue}`);
      if (p.doi) lines.push(`DO  - ${p.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")}`);
      if (p.url) lines.push(`UR  - ${p.url}`);
      if (p.abstract) lines.push(`AB  - ${p.abstract.replace(/\s+/g, " ").trim()}`);
      for (const tag of p.tags) {
        if (tag.trim()) lines.push(`KW  - ${tag.trim()}`);
      }
      lines.push("ER  - ");
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * Normalizes BibTeX cite keys across a set of papers so there are zero
 * duplicate keys (e.g. `kingma2014`, `kingma2014a`, `kingma2014b`).
 */
export function normalizeBibtexKeys(rawBibtex: string): string {
  const seen = new Map<string, number>();
  return rawBibtex.replace(/^(@[a-zA-Z]+\s*\{\s*)([^,\s]+)(\s*,)/gm, (_m, head: string, key: string, tail: string) => {
    const lower = key.toLowerCase();
    const count = seen.get(lower) ?? 0;
    seen.set(lower, count + 1);
    if (count === 0) return `${head}${key}${tail}`;
    const suffix = String.fromCharCode(96 + count); // a, b, c...
    return `${head}${key}${suffix}${tail}`;
  });
}
