import type { PaperSummary } from "@weaveforge/core";
import { relayUrl } from "@/lib/parts";
import { semanticScholarUrl } from "@/lib/semantic-scholar-fetch";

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

const OPENALEX_URL = "https://api.openalex.org/works";
const HF_PAPERS_URL = "https://huggingface.co/api/papers/search";
const CROSSREF_URL = "https://api.crossref.org/works";
const EUROPEPMC_URL = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";
const DEFAULT_SOURCE_TIMEOUT_MS = 6000;
const CACHE_TTL_MS = 2 * 60 * 1000;
const searchCache = new Map<string, { at: number; combined: DiscoverPaperHit[]; warnings: string[] }>();

function withSourceTimeout(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  wasTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("timeout"));
  }, timeoutMs);
  return {
    signal: controller.signal,
    wasTimeout: () => timedOut,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}
const OPENALEX_SELECT =
  "id,title,doi,publication_year,authorships,cited_by_count,abstract_inverted_index,primary_location,open_access,best_oa_location,ids";
const S2_SEARCH_FIELDS =
  "title,authors,year,venue,externalIds,url,abstract,tldr,citationCount,openAccessPdf";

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

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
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

interface OpenAlexWork {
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

function arxivFromDoi(doi?: string): string | undefined {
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

interface S2SearchPaper {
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

async function queryOpenAlex(
  query: string,
  perSource: number,
  opts: Pick<DiscoverQueryOptions, "yearFrom" | "sort" | "openAlexKey" | "openAlexBaseUrl" | "signal">,
  fetchFn: typeof fetch,
): Promise<DiscoverPaperHit[]> {
  const base = opts.openAlexBaseUrl ?? OPENALEX_URL;
  const params = new URLSearchParams({
    search: query,
    "per-page": String(perSource),
    select: OPENALEX_SELECT,
  });
  if (opts.yearFrom) params.set("filter", `publication_year:>=${opts.yearFrom}`);
  if (opts.sort === "citations") params.set("sort", "cited_by_count:desc");
  else if (opts.sort === "newest") params.set("sort", "publication_date:desc");
  if (opts.openAlexKey) params.set("api_key", opts.openAlexKey);

  const res = await fetchFn(`${base}?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) throw new Error(`OpenAlex returned ${res.status}`);
  const body = (await res.json()) as { results?: OpenAlexWork[] };
  return (body.results ?? [])
    .map(openAlexWorkToHit)
    .filter((h): h is DiscoverPaperHit => h !== null);
}

async function querySemanticScholar(
  query: string,
  perSource: number,
  opts: Pick<DiscoverQueryOptions, "yearFrom" | "apiKey" | "s2BaseUrl" | "signal">,
  fetchFn: typeof fetch,
): Promise<DiscoverPaperHit[]> {
  const base = opts.s2BaseUrl ?? semanticScholarUrl("graph/v1");
  const params = new URLSearchParams({
    query,
    limit: String(perSource),
    fields: S2_SEARCH_FIELDS,
  });
  if (opts.yearFrom) params.set("year", `${opts.yearFrom}-`);

  const init: RequestInit = {
    signal: opts.signal,
    ...(opts.apiKey ? { headers: { "x-api-key": opts.apiKey } } : {}),
  };
  // Direct fetch (no multi-second 429 retry loop) so live search fails fast on rate-limit
  // and falls back immediately to OpenAlex + arXiv.
  const res = await fetchFn(`${base}/paper/search?${params.toString()}`, init);
  if (!res.ok) throw new Error(`Semantic Scholar returned ${res.status}`);
  const body = (await res.json()) as { data?: S2SearchPaper[] };
  return (body.data ?? [])
    .map(semanticScholarPaperToHit)
    .filter((h): h is DiscoverPaperHit => h !== null);
}

async function queryHuggingFacePapers(
  query: string,
  perSource: number,
  opts: Pick<DiscoverQueryOptions, "hfBaseUrl" | "signal">,
  fetchFn: typeof fetch,
): Promise<DiscoverPaperHit[]> {
  const base = opts.hfBaseUrl ?? HF_PAPERS_URL;
  const params = new URLSearchParams({ q: query });
  const res = await fetchFn(`${base}?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) throw new Error(`Hugging Face Papers returned ${res.status}`);
  const rows = (await res.json()) as {
    paper?: {
      id?: string;
      title?: string;
      summary?: string;
      ai_summary?: string;
      publishedAt?: string;
      authors?: { name?: string }[];
    };
  }[];
  if (!Array.isArray(rows)) return [];
  const hits: DiscoverPaperHit[] = [];
  for (const row of rows.slice(0, perSource)) {
    const p = row?.paper;
    const title = p?.title?.trim();
    if (!title) continue;
    const arxivId = normalizeArxivKey(p?.id);
    const yearMatch = p?.publishedAt ? /^(\d{4})/.exec(p.publishedAt) : null;
    const year = yearMatch ? Number(yearMatch[1]) : undefined;
    const authors = (p?.authors ?? [])
      .map((a) => a.name?.trim())
      .filter((n): n is string => Boolean(n));
    const url = arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined;
    const pdfUrl = arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined;
    const key = arxivId ? `arxiv:${arxivId}` : `title:${normalizeTitleKey(title)}`;
    hits.push({
      key,
      title,
      authors,
      year,
      venue: arxivId ? "arXiv" : undefined,
      arxivId,
      url,
      pdfUrl,
      abstract: p?.summary?.replace(/\s+/g, " ").trim() || undefined,
      tldr: p?.ai_summary?.trim() || undefined,
      sources: ["huggingface"],
    });
  }
  return hits;
}

async function queryCrossref(
  query: string,
  perSource: number,
  opts: Pick<DiscoverQueryOptions, "yearFrom" | "sort" | "crossrefBaseUrl" | "signal">,
  fetchFn: typeof fetch,
): Promise<DiscoverPaperHit[]> {
  const base = opts.crossrefBaseUrl ?? CROSSREF_URL;
  const params = new URLSearchParams({
    query,
    rows: String(perSource),
    select: "DOI,title,author,issued,container-title,is-referenced-by-count,URL,link",
    mailto: "support@weaveforge.org",
  });
  if (opts.yearFrom) params.set("filter", `from-pub-date:${opts.yearFrom}`);
  if (opts.sort === "citations") params.set("sort", "is-referenced-by-count");
  else if (opts.sort === "newest") params.set("sort", "published");
  const res = await fetchFn(`${base}?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) throw new Error(`Crossref returned ${res.status}`);
  const body = (await res.json()) as {
    message?: {
      items?: {
        DOI?: string;
        title?: string[];
        author?: { given?: string; family?: string; name?: string }[];
        issued?: { "date-parts"?: number[][] };
        "container-title"?: string[];
        "is-referenced-by-count"?: number;
        URL?: string;
        link?: { URL?: string; "content-type"?: string }[];
      }[];
    };
  };
  const hits: DiscoverPaperHit[] = [];
  for (const item of body.message?.items ?? []) {
    const title = item.title?.[0]?.trim();
    if (!title) continue;
    const doi = normalizeDoiKey(item.DOI);
    const arxivId = arxivFromDoi(doi);
    const authors = (item.author ?? [])
      .map((a) => a.name?.trim() || [a.given, a.family].filter(Boolean).join(" ").trim())
      .filter((n): n is string => Boolean(n));
    const year = item.issued?.["date-parts"]?.[0]?.[0];
    const venue = item["container-title"]?.[0]?.trim() || undefined;
    const pdfLink = item.link?.find((l) => l["content-type"]?.includes("pdf"))?.URL;
    const pdfUrl = pdfLink || (arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined);
    const url = item.URL || (doi ? `https://doi.org/${doi}` : undefined);
    const key = doi ? `doi:${doi}` : arxivId ? `arxiv:${arxivId}` : `title:${normalizeTitleKey(title)}`;
    hits.push({
      key,
      title,
      authors,
      year: typeof year === "number" ? year : undefined,
      venue,
      doi,
      arxivId,
      url,
      pdfUrl,
      citationCount: typeof item["is-referenced-by-count"] === "number" ? item["is-referenced-by-count"] : undefined,
      sources: ["crossref"],
    });
  }
  return hits;
}

async function queryEuropePmc(
  query: string,
  perSource: number,
  opts: Pick<DiscoverQueryOptions, "yearFrom" | "sort" | "europePmcBaseUrl" | "signal">,
  fetchFn: typeof fetch,
): Promise<DiscoverPaperHit[]> {
  const base = opts.europePmcBaseUrl ?? EUROPEPMC_URL;
  const q = opts.yearFrom ? `${query} AND PUB_YEAR:[${opts.yearFrom} TO 2099]` : query;
  const params = new URLSearchParams({
    query: q,
    format: "json",
    pageSize: String(perSource),
    resultType: "core",
  });
  if (opts.sort === "citations") params.set("sort", "CITED desc");
  else if (opts.sort === "newest") params.set("sort", "P_PDATE_D desc");
  const res = await fetchFn(`${base}?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) throw new Error(`Europe PMC returned ${res.status}`);
  const body = (await res.json()) as {
    resultList?: {
      result?: {
        title?: string;
        doi?: string;
        pubYear?: string;
        journalTitle?: string;
        authorString?: string;
        abstractText?: string;
        citedByCount?: number;
        fullTextUrlList?: { fullTextUrl?: { url?: string; documentStyle?: string; availability?: string }[] };
      }[];
    };
  };
  const hits: DiscoverPaperHit[] = [];
  for (const r of body.resultList?.result ?? []) {
    const title = r.title?.replace(/\.$/, "").trim();
    if (!title) continue;
    const doi = normalizeDoiKey(r.doi);
    const arxivId = arxivFromDoi(doi);
    const year = r.pubYear ? Number(r.pubYear) : undefined;
    const authors = (r.authorString ?? "")
      .replace(/\.$/, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const fullUrls = r.fullTextUrlList?.fullTextUrl ?? [];
    const pdfUrl =
      fullUrls.find((u) => u.documentStyle === "pdf")?.url ||
      (arxivId ? `https://arxiv.org/pdf/${arxivId}` : undefined);
    const url = (doi ? `https://doi.org/${doi}` : undefined) || fullUrls[0]?.url;
    const key = doi ? `doi:${doi}` : arxivId ? `arxiv:${arxivId}` : `title:${normalizeTitleKey(title)}`;
    hits.push({
      key,
      title,
      authors,
      year: year && !Number.isNaN(year) ? year : undefined,
      venue: r.journalTitle?.trim() || undefined,
      doi,
      arxivId,
      url,
      pdfUrl,
      abstract: r.abstractText?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || undefined,
      citationCount: typeof r.citedByCount === "number" ? r.citedByCount : undefined,
      sources: ["europepmc"],
    });
  }
  return hits;
}

async function queryArxiv(
  query: string,
  perSource: number,
  opts: Pick<DiscoverQueryOptions, "sort" | "arxivBaseUrl" | "signal">,
  fetchFn: typeof fetch,
): Promise<DiscoverPaperHit[]> {
  const base = opts.arxivBaseUrl ?? relayUrl("/api/arxiv");
  const params = new URLSearchParams({
    search_query: `all:${query}`,
    max_results: String(perSource),
  });
  if (opts.sort === "newest") {
    params.set("sortBy", "submittedDate");
    params.set("sortOrder", "descending");
  }
  const res = await fetchFn(`${base}?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) throw new Error(`arXiv returned ${res.status}`);
  const xml = await res.text();
  return parseArxivAtomFeed(xml);
}

/**
 * Federated literature search across OpenAlex, Semantic Scholar, and arXiv in parallel.
 * Streams partial results via `onPartial` as each source finishes, enforces a per-source
 * timeout so a slow/rate-limited source never stalls results, and caches recent queries.
 */
export async function searchLiterature(opts: DiscoverQueryOptions): Promise<DiscoverSearchResult> {
  const query = opts.query.trim();
  if (!query) return { hits: [], warnings: [] };

  const useCache = !opts.fetchFn;
  const cacheKey = `${query.toLowerCase()}|${opts.yearFrom ?? ""}|${opts.sort ?? "relevance"}`;
  if (useCache) {
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      const deduped = dedupeAndMatchLibrary(cached.combined, opts.library ?? []);
      const hits = filterAndSortDiscoverHits(deduped, {
        yearFrom: opts.yearFrom,
        openAccessOnly: opts.openAccessOnly,
        sort: opts.sort,
        limit: opts.limit ?? 25,
      });
      return { hits, warnings: cached.warnings };
    }
  }

  const fetchFn: typeof fetch = opts.fetchFn ?? ((...args) => fetch(...args));
  const limit = opts.limit ?? 25;
  const perSource = Math.min(20, Math.max(10, Math.ceil(limit * 0.8)));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;

  const labels = [
    "Hugging Face Papers",
    "Europe PMC",
    "Crossref",
    "OpenAlex",
    "Semantic Scholar",
    "arXiv",
  ] as const;
  const combined: DiscoverPaperHit[] = [];
  const warnings: string[] = [];
  let succeeded = 0;

  const emitPartial = () => {
    if (!opts.onPartial || opts.signal?.aborted) return;
    const deduped = dedupeAndMatchLibrary(combined, opts.library ?? []);
    const hits = filterAndSortDiscoverHits(deduped, {
      yearFrom: opts.yearFrom,
      openAccessOnly: opts.openAccessOnly,
      sort: opts.sort,
      limit,
    });
    opts.onPartial({ hits, warnings: [...warnings] });
  };

  const runSource = async (
    index: number,
    fn: (signal: AbortSignal) => Promise<DiscoverPaperHit[]>,
  ): Promise<void> => {
    const guard = withSourceTimeout(opts.signal, timeoutMs);
    try {
      const rows = await fn(guard.signal);
      succeeded += 1;
      combined.push(...rows);
      emitPartial();
    } catch (err) {
      if (!guard.wasTimeout() && (opts.signal?.aborted || (err instanceof DOMException && err.name === "AbortError"))) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("429")) {
        warnings.push(`${labels[index]} rate-limited — showing results from other sources`);
      } else if (index >= 3 && !opts.fetchFn) {
        // Optional secondary source failed; keep warnings focused on rate limits or total outage.
      } else if (opts.fetchFn && index >= 3) {
        warnings.push(`${labels[index]} unavailable`);
      }
      if (succeeded > 0) emitPartial();
    } finally {
      guard.cleanup();
    }
  };

  const settled = await Promise.allSettled([
    runSource(0, (signal) => queryHuggingFacePapers(query, perSource, { ...opts, signal }, fetchFn)),
    runSource(1, (signal) => queryEuropePmc(query, perSource, { ...opts, signal }, fetchFn)),
    runSource(2, (signal) => queryCrossref(query, perSource, { ...opts, signal }, fetchFn)),
    runSource(3, (signal) => queryOpenAlex(query, perSource, { ...opts, signal }, fetchFn)),
    runSource(4, (signal) => querySemanticScholar(query, perSource, { ...opts, signal }, fetchFn)),
    runSource(5, (signal) => queryArxiv(query, perSource, { ...opts, signal }, fetchFn)),
  ]);

  for (const res of settled) {
    if (res.status === "rejected") {
      throw res.reason;
    }
  }

  if (succeeded === 0) {
    throw new Error("Could not reach literature search providers. Check your connection and try again.");
  }

  if (useCache) {
    searchCache.set(cacheKey, { at: Date.now(), combined: [...combined], warnings: [...warnings] });
    if (searchCache.size > 40) {
      const oldest = searchCache.keys().next().value;
      if (oldest) searchCache.delete(oldest);
    }
  }

  const deduped = dedupeAndMatchLibrary(combined, opts.library ?? []);
  const hits = filterAndSortDiscoverHits(deduped, {
    yearFrom: opts.yearFrom,
    openAccessOnly: opts.openAccessOnly,
    sort: opts.sort,
    limit,
  });

  return { hits, warnings };
}

/**
 * Fetch citing papers or references for a discovery result before adding it to the library.
 * Queries Semantic Scholar first and falls back to OpenAlex on failure or empty results.
 */
export async function fetchDiscoverNeighbours(
  seed: Pick<DiscoverPaperHit, "doi" | "arxivId" | "title">,
  kind: DiscoverNeighbourKind,
  library: readonly PaperSummary[] = [],
  opts: {
    apiKey?: string;
    openAlexKey?: string;
    limit?: number;
    fetchFn?: typeof fetch;
    s2BaseUrl?: string;
    openAlexBaseUrl?: string;
  } = {},
): Promise<DiscoverPaperHit[]> {
  const fetchFn: typeof fetch = opts.fetchFn ?? ((...args) => fetch(...args));
  const limit = opts.limit ?? 10;
  const doi = normalizeDoiKey(seed.doi);
  const arxiv = normalizeArxivKey(seed.arxivId);
  const paperId = arxiv ? `ARXIV:${arxiv}` : doi ? `DOI:${doi}` : null;
  if (!paperId) return [];

  let hits: DiscoverPaperHit[] = [];

  // 1. Semantic Scholar
  try {
    const base = opts.s2BaseUrl ?? semanticScholarUrl("graph/v1");
    const edge = kind === "citedBy" ? "citations" : "references";
    const nestedKey = kind === "citedBy" ? "citingPaper" : "citedPaper";
    const fields = S2_SEARCH_FIELDS.split(",")
      .map((f) => `${nestedKey}.${f}`)
      .join(",");
    const url = `${base}/paper/${encodeURIComponent(paperId)}/${edge}?fields=${encodeURIComponent(fields)}&limit=${limit + 5}`;
    const guard = withSourceTimeout(undefined, DEFAULT_SOURCE_TIMEOUT_MS);
    try {
      const init: RequestInit = {
        signal: guard.signal,
        ...(opts.apiKey ? { headers: { "x-api-key": opts.apiKey } } : {}),
      };
      const res = await fetchFn(url, init);
      if (res.ok) {
        const body = (await res.json()) as { data?: Record<string, S2SearchPaper | null>[] };
        hits = (body.data ?? [])
          .map((row) => semanticScholarPaperToHit(row[nestedKey] ?? {}))
          .filter((h): h is DiscoverPaperHit => h !== null);
      }
    } finally {
      guard.cleanup();
    }
  } catch {
    // Fall through to OpenAlex
  }

  // 2. OpenAlex fallback
  if (hits.length === 0) {
    const oaDoi = doi ?? (arxiv ? `10.48550/arxiv.${arxiv}` : undefined);
    if (oaDoi) {
      const base = opts.openAlexBaseUrl ?? OPENALEX_URL;
      const keyParam = opts.openAlexKey ? `&api_key=${encodeURIComponent(opts.openAlexKey)}` : "";
      const workRes = await fetchFn(
        `${base}/doi:${encodeURIComponent(oaDoi).replace(/%2F/gi, "/")}?select=id,referenced_works${keyParam}`,
      );
      if (workRes.ok) {
        const work = (await workRes.json()) as { id?: string; referenced_works?: string[] };
        const workId = work.id?.split("/").pop();
        if (workId) {
          const params = new URLSearchParams({
            select: OPENALEX_SELECT,
            "per-page": String(limit + 5),
          });
          if (kind === "citedBy") {
            params.set("filter", `cites:${workId}`);
            params.set("sort", "cited_by_count:desc");
          } else {
            const refIds = (work.referenced_works ?? [])
              .map((u) => u.split("/").pop())
              .filter(Boolean)
              .slice(0, 25);
            if (refIds.length === 0) return [];
            params.set("filter", `openalex_id:${refIds.join("|")}`);
          }
          if (opts.openAlexKey) params.set("api_key", opts.openAlexKey);
          const listRes = await fetchFn(`${base}?${params.toString()}`);
          if (listRes.ok) {
            const listBody = (await listRes.json()) as { results?: OpenAlexWork[] };
            hits = (listBody.results ?? [])
              .map(openAlexWorkToHit)
              .filter((h): h is DiscoverPaperHit => h !== null);
          }
        }
      }
    }
  }

  const deduped = dedupeAndMatchLibrary(hits, library);
  return filterAndSortDiscoverHits(deduped, {
    sort: kind === "citedBy" ? "citations" : "relevance",
    limit,
  });
}
