import type { PaperSummary } from "@weaveforge/core";
import { relayUrl } from "@/lib/parts";
import { semanticScholarUrl } from "@/lib/semantic-scholar-fetch";
import {
  arxivFromDoi,
  dedupeAndMatchLibrary,
  filterAndSortDiscoverHits,
  normalizeArxivKey,
  normalizeDoiKey,
  normalizeTitleKey,
  openAlexWorkToHit,
  parseArxivAtomFeed,
  semanticScholarPaperToHit,
  type DiscoverNeighbourKind,
  type DiscoverPaperHit,
  type DiscoverQueryOptions,
  type DiscoverSearchResult,
  type OpenAlexWork,
  type S2SearchPaper,
} from "./discover-papers-parse";

export {
  dedupeAndMatchLibrary,
  filterAndSortDiscoverHits,
  normalizeArxivKey,
  normalizeDoiKey,
  normalizeTitleKey,
  openAlexWorkToHit,
  parseArxivAtomFeed,
  reconstructOpenAlexAbstract,
  semanticScholarPaperToHit,
  type DiscoverNeighbourKind,
  type DiscoverPaperHit,
  type DiscoverQueryOptions,
  type DiscoverSearchResult,
  type DiscoverSort,
  type DiscoverSource,
} from "./discover-papers-parse";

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
