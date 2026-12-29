import type { PaperSummary } from "@weaveforge/core";

export type DiscoverSource =
  | "openalex"
  | "semantic-scholar"
  | "arxiv"
  | "huggingface"
  | "crossref"
  | "europepmc";
export type DiscoverSort = "relevance" | "citations" | "newest";
export type DiscoverNeighbourKind = "citedBy" | "references";

export interface DiscoverPaperHit {
  /** Stable deduplication key (doi / arxiv / normalized title). */
  key: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  url?: string;
  pdfUrl?: string;
  abstract?: string;
  tldr?: string;
  citationCount?: number;
  sources: DiscoverSource[];
  /** Existing library paper id when this hit is already in the user's library. */
  inLibraryId?: string;
}

export interface DiscoverQueryOptions {
  query: string;
  library?: readonly PaperSummary[];
  yearFrom?: number;
  openAccessOnly?: boolean;
  sort?: DiscoverSort;
  limit?: number;
  apiKey?: string;
  openAlexKey?: string;
  fetchFn?: typeof fetch;
  arxivBaseUrl?: string;
  openAlexBaseUrl?: string;
  s2BaseUrl?: string;
  hfBaseUrl?: string;
  crossrefBaseUrl?: string;
  europePmcBaseUrl?: string;
  signal?: AbortSignal;
  /** Per-source timeout in ms (defaults to 5000ms so a slow source never stalls search). */
  timeoutMs?: number;
  /** Called progressively as each source resolves so the UI shows hits immediately. */
  onPartial?: (partial: DiscoverSearchResult) => void;
}

export interface DiscoverSearchResult {
  hits: DiscoverPaperHit[];
  warnings: string[];
}

/** Normalize a DOI to bare lowercase form (e.g. `10.1145/12345`). */
export function normalizeDoiKey(doi?: string | null): string | undefined {
  if (!doi) return undefined;
  const cleaned = doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim()
    .toLowerCase();
  return cleaned || undefined;
}

/** Normalize an arXiv identifier to bare versionless lowercase form (e.g. `1706.03762`). */
export function normalizeArxivKey(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf)\//i, "")
    .replace(/^arxiv:\s*/i, "")
    .replace(/\.pdf$/i, "")
    .replace(/v\d+$/i, "")
    .trim()
    .toLowerCase();
  return trimmed || undefined;
}

/** Normalize a title for deduplication and library matching. */
export function normalizeTitleKey(title?: string | null): string {
  if (!title) return "";
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Reconstruct plain-text abstract from an OpenAlex inverted index. */
export function reconstructOpenAlexAbstract(
  inverted?: Record<string, number[]> | null,
): string | undefined {
  if (!inverted) return undefined;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === "number" && pos >= 0) {
        words[pos] = word;
      }
    }
  }
  const joined = words.filter((w): w is string => typeof w === "string" && w.length > 0).join(" ").trim();
  return joined || undefined;
}

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
};

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&(?:amp|lt|gt|quot|#39|apos);/g, (entity) => XML_ENTITIES[entity] ?? entity)
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
  return match?.[1] ? decodeXmlEntities(match[1]) : undefined;
}

/** Parse an arXiv Atom XML feed into normalized discovery hits (environment-independent). */
export function parseArxivAtomFeed(xml: string): DiscoverPaperHit[] {
  const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  const hits: DiscoverPaperHit[] = [];

  for (const entry of entries) {
    const title = extractTag(entry, "title");
    if (!title) continue;

    const rawId = extractTag(entry, "id");
    const arxivId = normalizeArxivKey(rawId);
    const published = extractTag(entry, "published");
    const yearMatch = published ? /^(\d{4})/.exec(published) : null;
    const year = yearMatch ? Number(yearMatch[1]) : undefined;

    const authorBlocks = entry.match(/<author\b[\s\S]*?<\/author>/gi) ?? [];
    const authors = authorBlocks
      .map((b) => extractTag(b, "name"))
      .filter((name): name is string => Boolean(name));

    const abstract = extractTag(entry, "summary");
    const doi = normalizeDoiKey(extractTag(entry, "arxiv:doi"));
    const primaryCatMatch = /<arxiv:primary_category\b[^>]*term="([^"]+)"/i.exec(entry);
    const venue = primaryCatMatch?.[1] ? `arXiv (${primaryCatMatch[1]})` : "arXiv";

    const url = arxivId ? `https://arxiv.org/abs/${arxivId}` : rawId;
    const pdfUrl = arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined;
    const key = doi ? `doi:${doi}` : arxivId ? `arxiv:${arxivId}` : `title:${normalizeTitleKey(title)}`;

    hits.push({
      key,
      title,
      authors,
      year,
      venue,
      doi,
      arxivId,
      url,
      pdfUrl,
      abstract,
      sources: ["arxiv"],
    });
  }

  return hits;
}

export interface OpenAlexWork {
  id?: string;
  title?: string | null;
  doi?: string | null;
  publication_year?: number;
  authorships?: { author?: { display_name?: string } }[];
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  open_access?: { oa_url?: string | null; is_oa?: boolean } | null;
  best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null;
  primary_location?: {
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: { display_name?: string | null } | null;
  } | null;
  ids?: { doi?: string | null; openalex?: string | null } | null;
}

function arxivFromUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const match = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+)/i.exec(url);
  return match?.[1] ? normalizeArxivKey(match[1]) : undefined;
}

export function arxivFromDoi(doi?: string): string | undefined {
  if (!doi) return undefined;
  const match = /^10\.48550\/arxiv\.(.+)$/i.exec(doi);
  return match?.[1] ? normalizeArxivKey(match[1]) : undefined;
}

export function openAlexWorkToHit(work: OpenAlexWork): DiscoverPaperHit | null {
  const title = work.title?.trim();
  if (!title) return null;

  const doi = normalizeDoiKey(work.doi ?? work.ids?.doi);
  const pdfUrl =
    work.best_oa_location?.pdf_url ||
    work.primary_location?.pdf_url ||
    work.open_access?.oa_url ||
    undefined;
  const url =
    work.primary_location?.landing_page_url ||
    work.best_oa_location?.landing_page_url ||
    (doi ? `https://doi.org/${doi}` : undefined) ||
    work.id;
  const arxivId = arxivFromDoi(doi) ?? arxivFromUrl(pdfUrl) ?? arxivFromUrl(url);
  const resolvedPdfUrl = pdfUrl || (arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined);

  const authors = (work.authorships ?? [])
    .map((a) => a.author?.display_name?.trim())
    .filter((name): name is string => Boolean(name));

  const venue = work.primary_location?.source?.display_name?.trim() || undefined;
  const key = doi ? `doi:${doi}` : arxivId ? `arxiv:${arxivId}` : `title:${normalizeTitleKey(title)}`;

  return {
    key,
    title,
    authors,
    year: typeof work.publication_year === "number" ? work.publication_year : undefined,
    venue,
    doi,
    arxivId,
    url: url || undefined,
    pdfUrl: resolvedPdfUrl,
    abstract: reconstructOpenAlexAbstract(work.abstract_inverted_index),
    citationCount: typeof work.cited_by_count === "number" ? work.cited_by_count : undefined,
    sources: ["openalex"],
  };
}

export interface S2SearchPaper {
  title?: string;
  year?: number;
  venue?: string;
  abstract?: string | null;
  tldr?: { text?: string | null } | null;
  url?: string;
  citationCount?: number;
  authors?: { name?: string }[];
  externalIds?: { DOI?: string; ArXiv?: string } | null;
  openAccessPdf?: { url?: string | null } | null;
}

export function semanticScholarPaperToHit(paper: S2SearchPaper): DiscoverPaperHit | null {
  const title = paper.title?.trim();
  if (!title) return null;

  const doi = normalizeDoiKey(paper.externalIds?.DOI);
  const arxivId = normalizeArxivKey(paper.externalIds?.ArXiv);
  const pdfUrl =
    paper.openAccessPdf?.url?.trim() ||
    (arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined);
  const url =
    paper.url?.trim() ||
    (doi ? `https://doi.org/${doi}` : undefined) ||
    (arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined);
  const authors = (paper.authors ?? [])
    .map((a) => a.name?.trim())
    .filter((name): name is string => Boolean(name));
  const venue = paper.venue?.trim() || undefined;
  const key = doi ? `doi:${doi}` : arxivId ? `arxiv:${arxivId}` : `title:${normalizeTitleKey(title)}`;

  return {
    key,
    title,
    authors,
    year: typeof paper.year === "number" ? paper.year : undefined,
    venue,
    doi,
    arxivId,
    url,
    pdfUrl,
    abstract: paper.abstract?.trim() || undefined,
    tldr: paper.tldr?.text?.trim() || undefined,
    citationCount: typeof paper.citationCount === "number" ? paper.citationCount : undefined,
    sources: ["semantic-scholar"],
  };
}

function mergeTwoHits(existing: DiscoverPaperHit, incoming: DiscoverPaperHit): DiscoverPaperHit {
  const sources = Array.from(new Set([...existing.sources, ...incoming.sources]));
  const citationCount =
    existing.citationCount !== undefined && incoming.citationCount !== undefined
      ? Math.max(existing.citationCount, incoming.citationCount)
      : (existing.citationCount ?? incoming.citationCount);

  return {
    key: existing.key,
    title: existing.title.length >= incoming.title.length ? existing.title : incoming.title,
    authors: existing.authors.length > 0 ? existing.authors : incoming.authors,
    year: existing.year ?? incoming.year,
    venue: existing.venue || incoming.venue,
    doi: existing.doi ?? incoming.doi,
    arxivId: existing.arxivId ?? incoming.arxivId,
    url: existing.url ?? incoming.url,
    pdfUrl: existing.pdfUrl ?? incoming.pdfUrl,
    abstract:
      (existing.abstract?.length ?? 0) >= (incoming.abstract?.length ?? 0)
        ? (existing.abstract ?? incoming.abstract)
        : incoming.abstract,
    tldr: existing.tldr ?? incoming.tldr,
    citationCount,
    sources,
    inLibraryId: existing.inLibraryId ?? incoming.inLibraryId,
  };
}

/** Deduplicate hits across sources by DOI, arXiv ID, or normalized title, and tag library matches. */
export function dedupeAndMatchLibrary(
  hits: readonly DiscoverPaperHit[],
  library: readonly PaperSummary[] = [],
): DiscoverPaperHit[] {
  const libByDoi = new Map<string, string>();
  const libByArxiv = new Map<string, string>();
  const libByTitle = new Map<string, string>();

  for (const paper of library) {
    const doi = normalizeDoiKey(paper.doi);
    if (doi) libByDoi.set(doi, paper.id);
    const arxiv = normalizeArxivKey(paper.arxivId);
    if (arxiv) libByArxiv.set(arxiv, paper.id);
    const title = normalizeTitleKey(paper.title);
    if (title) libByTitle.set(title, paper.id);
  }

  const merged: DiscoverPaperHit[] = [];
  const byDoi = new Map<string, number>();
  const byArxiv = new Map<string, number>();
  const byTitle = new Map<string, number>();

  for (const raw of hits) {
    const doi = normalizeDoiKey(raw.doi);
    const arxiv = normalizeArxivKey(raw.arxivId);
    const titleKey = normalizeTitleKey(raw.title);
    if (!titleKey) continue;

    const hit: DiscoverPaperHit = {
      ...raw,
      doi,
      arxivId: arxiv,
      inLibraryId:
        (doi ? libByDoi.get(doi) : undefined) ??
        (arxiv ? libByArxiv.get(arxiv) : undefined) ??
        libByTitle.get(titleKey),
    };

    const existingIndex =
      (doi !== undefined ? byDoi.get(doi) : undefined) ??
      (arxiv !== undefined ? byArxiv.get(arxiv) : undefined) ??
      byTitle.get(titleKey);

    if (existingIndex !== undefined) {
      const combined = mergeTwoHits(merged[existingIndex]!, hit);
      merged[existingIndex] = combined;
      if (combined.doi) byDoi.set(combined.doi, existingIndex);
      if (combined.arxivId) byArxiv.set(combined.arxivId, existingIndex);
      byTitle.set(normalizeTitleKey(combined.title), existingIndex);
    } else {
      const idx = merged.length;
      merged.push(hit);
      if (doi) byDoi.set(doi, idx);
      if (arxiv) byArxiv.set(arxiv, idx);
      byTitle.set(titleKey, idx);
    }
  }

  return merged;
}

/** Apply year, open-access PDF, and sort filters to deduplicated hits. */
export function filterAndSortDiscoverHits(
  hits: readonly DiscoverPaperHit[],
  opts: { yearFrom?: number; openAccessOnly?: boolean; sort?: DiscoverSort; limit?: number } = {},
): DiscoverPaperHit[] {
  let out = hits.filter((hit) => {
    if (opts.yearFrom && (hit.year === undefined || hit.year < opts.yearFrom)) return false;
    if (opts.openAccessOnly && !hit.pdfUrl) return false;
    return true;
  });

  if (opts.sort === "citations") {
    out = [...out].sort((a, b) => (b.citationCount ?? -1) - (a.citationCount ?? -1));
  } else if (opts.sort === "newest") {
    out = [...out].sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  } else {
    // Relevance: gently prefer hits corroborated by multiple sources while preserving order.
    out = [...out].sort((a, b) => b.sources.length - a.sources.length);
  }

  return opts.limit ? out.slice(0, opts.limit) : out;
}
