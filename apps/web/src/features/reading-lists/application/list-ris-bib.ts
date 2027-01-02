import type { Paper } from "@weaveforge/core";
import { normalizeBibtexCiteKeys, normalizeDoi } from "@/lib/export-utils";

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
      const doi = normalizeDoi(p.doi);
      if (doi) lines.push(`DO  - ${doi}`);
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
 * duplicate keys (e.g. `kingma2014`, `kingma2014a`, `kingma2014b`, …, `kingma2014aa`).
 */
export function normalizeBibtexKeys(rawBibtex: string): string {
  return normalizeBibtexCiteKeys(rawBibtex);
}
