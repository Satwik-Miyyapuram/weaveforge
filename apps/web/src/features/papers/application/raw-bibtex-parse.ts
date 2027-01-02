import { normalizeDoi } from "@/lib/export-utils";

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

function stripOuterDelimiter(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function unbrace(raw: string): string {
  const inner = stripOuterDelimiter(raw);
  return inner.replace(/\\"/g, '"').replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Extracts the raw value (including outer `{...}` or `"..."`) of a BibTeX field
 * using a balanced-brace scanner that supports arbitrary nesting depth, quoted
 * strings with `\"` escapes, and bare numeric/macro values.
 */
function extractRawField(bib: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|[,\\s{])${name}\\s*=\\s*`, "gi");
  const m = re.exec(bib);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  if (i >= bib.length) return undefined;

  const ch = bib[i]!;
  if (ch === "{") {
    let depth = 0;
    const start = i;
    while (i < bib.length) {
      const c = bib[i]!;
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) return bib.slice(start, i + 1);
      }
      i += 1;
    }
    return undefined;
  }

  if (ch === '"') {
    const start = i;
    i += 1;
    let depth = 0;
    while (i < bib.length) {
      const c = bib[i]!;
      if (c === "\\" && i + 1 < bib.length) {
        i += 2;
        continue;
      }
      if (c === "{") depth += 1;
      else if (c === "}" && depth > 0) depth -= 1;
      else if (c === '"' && depth === 0) return bib.slice(start, i + 1);
      i += 1;
    }
    return undefined;
  }

  const start = i;
  while (i < bib.length && !/[,}\s]/.test(bib[i]!)) {
    i += 1;
  }
  return bib.slice(start, i) || undefined;
}

function extractField(bib: string, name: string): string | undefined {
  const raw = extractRawField(bib, name);
  if (!raw) return undefined;
  const val = unbrace(raw);
  return val || undefined;
}

/** Splits a BibTeX author list on top-level `and` (outside `{...}` braces). */
function splitTopLevelAuthors(rawAuthorValue: string): string[] {
  const inner = stripOuterDelimiter(rawAuthorValue);
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c === "{") {
      depth += 1;
    } else if (c === "}" && depth > 0) {
      depth -= 1;
    } else if (depth === 0 && /\s/.test(c)) {
      const rest = inner.slice(i);
      const sep = /^\s+and\s+/i.exec(rest);
      if (sep) {
        out.push(inner.slice(start, i).trim());
        i += sep[0].length - 1;
        start = i + 1;
      }
    }
  }
  out.push(inner.slice(start).trim());
  return out.filter(Boolean);
}

function isBracedLiteral(s: string): boolean {
  if (!s.startsWith("{") || !s.endsWith("}")) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") depth += 1;
    else if (s[i] === "}") {
      depth -= 1;
      if (depth === 0 && i < s.length - 1) return false;
    }
  }
  return depth === 0;
}

/** Parses a single pasted BibTeX entry into fields ready for `addManual`. */
export function parseRawBibtexEntry(raw: string): ParsedBibtexPaper | null {
  if (!looksLikeRawBibtex(raw)) return null;
  const title = extractField(raw, "title");
  if (!title) return null;
  const authorRaw = extractRawField(raw, "author");
  const authors = authorRaw
    ? splitTopLevelAuthors(authorRaw)
        .map((a) => {
          if (isBracedLiteral(a)) return unbrace(a);
          const cleaned = unbrace(a);
          const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
          return parts.length === 2 ? `${parts[1]} ${parts[0]}` : cleaned;
        })
        .filter(Boolean)
    : [];
  const yearStr = extractField(raw, "year");
  const yearNum = yearStr ? Number(yearStr) : NaN;
  const venue = extractField(raw, "booktitle") ?? extractField(raw, "journal");
  const doi = normalizeDoi(extractField(raw, "doi")) || undefined;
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
