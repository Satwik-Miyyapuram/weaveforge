export interface ParsedBibtexPaper {
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  url?: string;
  abstract?: string;
  bibtex: string;
}

/** Detects whether a pasted string looks like a raw BibTeX entry (e.g. from Google Scholar). */
export function looksLikeRawBibtex(input: string): boolean {
  return /^\s*@[a-zA-Z]+\s*\{\s*[^,\s]+,/m.test(input);
}

function unbrace(raw: string): string {
  let s = raw.trim();
  while ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith('"') && s.endsWith('"'))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

function extractField(bib: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*(\\{(?:[^{}]|\\{[^{}]*\\})*\\}|"(?:[^"\\\\]|\\\\.)*"|\\d+)`, "i");
  const m = bib.match(re);
  if (!m?.[1]) return undefined;
  const val = unbrace(m[1]);
  return val || undefined;
}

/** Parses a single pasted BibTeX entry into fields ready for `addManual`. */
export function parseRawBibtexEntry(raw: string): ParsedBibtexPaper | null {
  if (!looksLikeRawBibtex(raw)) return null;
  const title = extractField(raw, "title");
  if (!title) return null;
  const authorRaw = extractField(raw, "author") ?? "";
  const authors = authorRaw
    .split(/\s+and\s+/i)
    .map((a) => {
      const parts = a.split(",").map((p) => p.trim()).filter(Boolean);
      return parts.length === 2 ? `${parts[1]} ${parts[0]}` : a.trim();
    })
    .filter(Boolean);
  const yearStr = extractField(raw, "year");
  const yearNum = yearStr ? Number(yearStr) : NaN;
  const venue = extractField(raw, "booktitle") ?? extractField(raw, "journal");
  const doi = extractField(raw, "doi")?.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
  const url = extractField(raw, "url") ?? (doi ? `https://doi.org/${doi}` : undefined);
  const abstract = extractField(raw, "abstract");
  return {
    title,
    authors,
    year: Number.isInteger(yearNum) ? yearNum : undefined,
    venue,
    doi,
    url,
    abstract,
    bibtex: raw.trim(),
  };
}
