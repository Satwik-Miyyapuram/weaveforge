import type { Paper, ReportSection } from "@weaveforge/core";

export type ReferenceStyle = "ieee" | "apa";

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function extractBibtexKey(bibtex?: string): string | null {
  if (!bibtex) return null;
  const m = bibtex.match(/@[a-zA-Z]+\s*\{\s*([^,\s]+)\s*,/);
  return m?.[1]?.trim().toLowerCase() ?? null;
}

function derivedCiteKey(paper: Paper): string {
  const firstAuthor = paper.authors[0]?.trim() || "paper";
  const lastName = firstAuthor.split(/\s+/).pop() || firstAuthor;
  const cleanAuthor = lastName.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${cleanAuthor}${paper.year ?? ""}`;
}

/**
 * Extracts all citation tokens from Markdown/LaTeX section text in order of
 * first appearance: `[[Title]]`, `[[Title|alias]]`, `[@key]`, `\cite{a,b}`.
 */
export function extractCitationTokens(text: string): string[] {
  const tokens: string[] = [];
  const re =
    /\[\[([^\]|#]+?)(?:[|#][^\]]*)?\]\]|\[@([A-Za-z0-9_.:-]+)\]|\\cite[pt*?]?\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) {
      tokens.push(m[1].trim());
    } else if (m[2]) {
      tokens.push(m[2].trim());
    } else if (m[3]) {
      for (const part of m[3].split(",")) {
        const trimmed = part.trim();
        if (trimmed) tokens.push(trimmed);
      }
    }
  }
  return tokens;
}

/**
 * Scans report sections in order and returns ONLY the papers actually cited,
 * deduplicated and ordered by first appearance.
 */
export function extractCitedPapers(
  sections: readonly Pick<ReportSection, "title" | "notes">[],
  papers: readonly Paper[],
): Paper[] {
  const byTitle = new Map<string, Paper>();
  const byKey = new Map<string, Paper>();
  for (const p of papers) {
    const t = norm(p.title);
    if (t && !byTitle.has(t)) byTitle.set(t, p);
    const explicitKey = extractBibtexKey(p.bibtex);
    if (explicitKey && !byKey.has(explicitKey)) byKey.set(explicitKey, p);
    const derived = derivedCiteKey(p);
    if (derived && !byKey.has(derived)) byKey.set(derived, p);
    if (p.arxivId) byKey.set(p.arxivId.toLowerCase(), p);
    if (p.doi) byKey.set(p.doi.toLowerCase(), p);
  }

  const seen = new Set<string>();
  const cited: Paper[] = [];
  for (const s of sections) {
    const body = `${s.title ?? ""}\n${s.notes ?? ""}`;
    for (const raw of extractCitationTokens(body)) {
      const hit =
        byTitle.get(norm(raw)) ??
        byKey.get(raw.toLowerCase()) ??
        byKey.get(raw.toLowerCase().replace(/^cite:/, ""));
      if (hit && !seen.has(hit.id)) {
        seen.add(hit.id);
        cited.push(hit);
      }
    }
  }
  return cited;
}

function formatAuthorIeee(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return name.trim();
  const last = parts.pop()!;
  const initials = parts.map((p) => `${p[0]!.toUpperCase()}.`).join(" ");
  return `${initials} ${last}`;
}

function formatAuthorApa(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return name.trim();
  const last = parts.pop()!;
  const initials = parts.map((p) => `${p[0]!.toUpperCase()}.`).join(" ");
  return `${last}, ${initials}`;
}

/** Deduplicates colliding BibTeX cite keys (`kingma2014`, `kingma2014a`, `kingma2014b`). */
export function normalizeBibtexCiteKeys(rawBibtex: string): string {
  const seen = new Map<string, number>();
  return rawBibtex.replace(/^(@[a-zA-Z]+\s*\{\s*)([^,\s]+)(\s*,)/gm, (_m, head: string, key: string, tail: string) => {
    const lower = key.toLowerCase();
    const count = seen.get(lower) ?? 0;
    seen.set(lower, count + 1);
    if (count === 0) return `${head}${key}${tail}`;
    return `${head}${key}${String.fromCharCode(96 + count)}${tail}`;
  });
}

/** Formats cited papers as a ready-to-paste IEEE or APA reference list. */
export function formatReferenceList(
  cited: readonly Paper[],
  style: ReferenceStyle,
): string {
  if (cited.length === 0) return "";
  return cited
    .map((p, idx) => {
      const venue = (p.venue ?? "").trim();
      const year = p.year ? String(p.year) : "n.d.";
      if (style === "ieee") {
        const authors =
          p.authors.length > 0
            ? p.authors.map(formatAuthorIeee).join(", ")
            : "Unknown";
        const tail = [venue, p.year ? String(p.year) : ""].filter(Boolean).join(", ");
        return `[${idx + 1}] ${authors}, "${p.title},"${tail ? ` ${tail}.` : ""}`;
      }
      const authors =
        p.authors.length > 0
          ? p.authors.map(formatAuthorApa).join(", ")
          : "Unknown";
      const doiPart = p.doi ? ` https://doi.org/${p.doi.replace(/^https?:\/\/doi\.org\//i, "")}` : "";
      return `${authors} (${year}). ${p.title}.${venue ? ` *${venue}*.` : ""}${doiPart}`;
    })
    .join("\n");
}
