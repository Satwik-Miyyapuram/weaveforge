import type { Paper } from "@weaveforge/core";
import { normalizeDoi as normalizeDoiBase } from "@/lib/export-utils";

export interface SnowballPaper {
  openalexId: string;
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  url?: string;
  citedByCount?: number;
}

export interface SnowballResult {
  references: SnowballPaper[];
  citedBy: SnowballPaper[];
}

interface OpenAlexAuthorship {
  author?: { display_name?: string };
}

interface OpenAlexWorkRaw {
  id?: string;
  display_name?: string;
  title?: string;
  publication_year?: number;
  doi?: string;
  cited_by_count?: number;
  referenced_works?: string[];
  authorships?: OpenAlexAuthorship[];
  primary_location?: {
    landing_page_url?: string;
    pdf_url?: string;
  };
}

function normalizeDoi(doi?: string | null): string {
  return normalizeDoiBase(doi).toLowerCase();
}

function normalizeTitle(title?: string | null): string {
  return (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function shortOpenAlexId(id: string): string {
  const m = id.match(/W\d+$/i);
  return m ? m[0].toUpperCase() : id;
}

/** Converts an OpenAlex work JSON object into a compact SnowballPaper. */
export function parseOpenAlexWork(raw: OpenAlexWorkRaw): SnowballPaper | null {
  const title = (raw.display_name || raw.title || "").trim();
  const id = (raw.id || "").trim();
  if (!title || !id) return null;
  const authors = (raw.authorships ?? [])
    .map((a) => a.author?.display_name?.trim() || "")
    .filter(Boolean);
  const doi = raw.doi ? normalizeDoi(raw.doi) : undefined;
  const url =
    raw.primary_location?.pdf_url ||
    raw.primary_location?.landing_page_url ||
    (doi ? `https://doi.org/${doi}` : undefined);
  return {
    openalexId: shortOpenAlexId(id),
    title,
    authors,
    year: typeof raw.publication_year === "number" ? raw.publication_year : undefined,
    doi: doi || undefined,
    url,
    citedByCount: typeof raw.cited_by_count === "number" ? raw.cited_by_count : undefined,
  };
}

/** Removes candidates that already exist in the user's paper library (by DOI or normalized title). */
export function filterExistingPapers(
  candidates: readonly SnowballPaper[],
  existingPapers: readonly Pick<Paper, "doi" | "title">[],
): SnowballPaper[] {
  const existingDois = new Set(existingPapers.map((p) => normalizeDoi(p.doi)).filter(Boolean));
  const existingTitles = new Set(existingPapers.map((p) => normalizeTitle(p.title)).filter(Boolean));
  const seen = new Set<string>();
  const out: SnowballPaper[] = [];
  for (const c of candidates) {
    const doi = normalizeDoi(c.doi);
    const title = normalizeTitle(c.title);
    if (doi && existingDois.has(doi)) continue;
    if (title && existingTitles.has(title)) continue;
    const key = doi || title || c.openalexId;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

const OPENALEX_SELECT =
  "id,display_name,publication_year,doi,cited_by_count,authorships,primary_location";

/**
 * Fetches outgoing references and incoming citing papers for a seed paper from
 * OpenAlex (free, no API key required), excluding papers already in the library.
 */
export async function fetchCitationSnowball(
  seed: Pick<Paper, "title" | "doi" | "arxivId">,
  existingPapers: readonly Pick<Paper, "doi" | "title">[],
  opts?: { fetchFn?: typeof fetch; limit?: number; signal?: AbortSignal },
): Promise<SnowballResult> {
  const fetchFn: typeof fetch = opts?.fetchFn ?? ((...args) => fetch(...args));
  const limit = opts?.limit ?? 8;
  const fetchInit: RequestInit | undefined = opts?.signal ? { signal: opts.signal } : undefined;

  // 1. Resolve the seed paper in OpenAlex.
  let seedWork: OpenAlexWorkRaw | null = null;
  const cleanDoi = normalizeDoi(seed.doi);
  if (cleanDoi) {
    const res = await fetchFn(
      `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}?select=id,display_name,referenced_works`,
      fetchInit,
    );
    if (res.ok) seedWork = (await res.json()) as OpenAlexWorkRaw;
  }
  if (!seedWork && seed.title.trim()) {
    const res = await fetchFn(
      `https://api.openalex.org/works?search=${encodeURIComponent(seed.title.trim())}&per-page=1&select=id,display_name,referenced_works`,
      fetchInit,
    );
    if (res.ok) {
      const json = (await res.json()) as { results?: OpenAlexWorkRaw[] };
      seedWork = json.results?.[0] ?? null;
    }
  }
  if (!seedWork?.id) {
    return { references: [], citedBy: [] };
  }

  const seedShortId = shortOpenAlexId(seedWork.id);
  const refIds = (seedWork.referenced_works ?? []).slice(0, 20).map(shortOpenAlexId);

  // 2. Fetch references and cited-by in parallel.
  const [refsRaw, citedByRaw] = await Promise.all([
    refIds.length > 0
      ? fetchFn(
          `https://api.openalex.org/works?filter=openalex_id:${refIds.join("|")}&sort=cited_by_count:desc&per-page=20&select=${OPENALEX_SELECT}`,
          fetchInit,
        )
          .then((r) => (r.ok ? (r.json() as Promise<{ results?: OpenAlexWorkRaw[] }>) : { results: [] }))
          .then((j) => j.results ?? [])
          .catch((err) => {
            if (opts?.signal?.aborted) throw err;
            return [] as OpenAlexWorkRaw[];
          })
      : Promise.resolve([] as OpenAlexWorkRaw[]),
    fetchFn(
      `https://api.openalex.org/works?filter=cites:${encodeURIComponent(seedShortId)}&sort=cited_by_count:desc&per-page=20&select=${OPENALEX_SELECT}`,
      fetchInit,
    )
      .then((r) => (r.ok ? (r.json() as Promise<{ results?: OpenAlexWorkRaw[] }>) : { results: [] }))
      .then((j) => j.results ?? [])
      .catch((err) => {
        if (opts?.signal?.aborted) throw err;
        return [] as OpenAlexWorkRaw[];
      }),
  ]);

  const parsedRefs = refsRaw.map(parseOpenAlexWork).filter((x): x is SnowballPaper => x !== null);
  const parsedCitedBy = citedByRaw.map(parseOpenAlexWork).filter((x): x is SnowballPaper => x !== null);

  return {
    references: filterExistingPapers(parsedRefs, existingPapers).slice(0, limit),
    citedBy: filterExistingPapers(parsedCitedBy, existingPapers).slice(0, limit),
  };
}
