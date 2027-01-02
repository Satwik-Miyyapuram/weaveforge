import type { PaperSummary } from "@weaveforge/core";
import { normalizeDoi } from "@/lib/export-utils";

export interface WatchlistTopic {
  id: string;
  query: string;
  createdAt: string;
  lastCheckedAt?: string;
  dismissedIds: string[];
}

export interface WatchlistHit {
  openalexId: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  url?: string;
  citedByCount?: number;
  matchedQuery: string;
}

interface OpenAlexRaw {
  id?: string;
  display_name?: string;
  publication_year?: number;
  doi?: string;
  cited_by_count?: number;
  authorships?: { author?: { display_name?: string } }[];
  primary_location?: {
    landing_page_url?: string;
    pdf_url?: string;
    source?: { display_name?: string };
  };
}

const STORAGE_PREFIX = "wf.paper.watchlist.v1:";

function storageKey(projectId?: string | null): string {
  return `${STORAGE_PREFIX}${projectId || "default"}`;
}

export function loadWatchlist(projectId?: string | null): WatchlistTopic[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(storageKey(projectId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as WatchlistTopic[]) : [];
  } catch {
    return [];
  }
}

export function saveWatchlist(projectId: string | null | undefined, topics: readonly WatchlistTopic[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(storageKey(projectId), JSON.stringify(topics));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function normDoi(doi?: string | null): string {
  return normalizeDoi(doi).toLowerCase();
}

function normTitle(title?: string | null): string {
  return (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function shortId(id: string): string {
  const m = id.match(/W\d+$/i);
  return m ? m[0].toUpperCase() : id;
}

const SELECT_FIELDS =
  "id,display_name,publication_year,doi,cited_by_count,authorships,primary_location";

/**
 * Fetches newest matching papers from OpenAlex for each saved watchlist topic,
 * excluding papers already in the user's library and dismissed entries.
 */
export async function fetchWatchlistHits(
  topics: readonly WatchlistTopic[],
  existingPapers: readonly Pick<PaperSummary, "doi" | "title">[],
  opts?: { fetchFn?: typeof fetch; perTopic?: number; signal?: AbortSignal },
): Promise<WatchlistHit[]> {
  if (topics.length === 0 || opts?.signal?.aborted) return [];
  const fetchFn: typeof fetch = opts?.fetchFn ?? ((...args) => fetch(...args));
  const perTopic = opts?.perTopic ?? 8;
  const signal = opts?.signal;

  const existingDois = new Set(existingPapers.map((p) => normDoi(p.doi)).filter(Boolean));
  const existingTitles = new Set(existingPapers.map((p) => normTitle(p.title)).filter(Boolean));
  const dismissed = new Set(topics.flatMap((t) => t.dismissedIds));

  let attempted = 0;
  let firstError: unknown = null;
  let succeeded = 0;

  const perTopicHits = await Promise.all(
    topics.map(async (topic) => {
      if (signal?.aborted) return [] as WatchlistHit[];
      const q = topic.query.trim();
      if (!q) return [] as WatchlistHit[];
      attempted += 1;
      try {
        const res = await fetchFn(
          `https://api.openalex.org/works?search=${encodeURIComponent(q)}&sort=publication_date:desc&per-page=${perTopic}&select=${SELECT_FIELDS}`,
          signal ? { signal } : undefined,
        );
        if (!res.ok) {
          if (firstError === null) firstError = new Error(`OpenAlex returned ${res.status}`);
          return [] as WatchlistHit[];
        }
        const json = (await res.json()) as { results?: OpenAlexRaw[] };
        succeeded += 1;
        const hits: WatchlistHit[] = [];
        for (const raw of json.results ?? []) {
          const title = (raw.display_name ?? "").trim();
          const rawId = (raw.id ?? "").trim();
          if (!title || !rawId) continue;
          const openalexId = shortId(rawId);
          if (dismissed.has(openalexId)) continue;
          const doi = normDoi(raw.doi) || undefined;
          if (doi && existingDois.has(doi)) continue;
          if (existingTitles.has(normTitle(title))) continue;
          const authors = (raw.authorships ?? [])
            .map((a) => a.author?.display_name?.trim() || "")
            .filter(Boolean);
          const url =
            raw.primary_location?.pdf_url ||
            raw.primary_location?.landing_page_url ||
            (doi ? `https://doi.org/${doi}` : undefined);
          hits.push({
            openalexId,
            title,
            authors,
            year: typeof raw.publication_year === "number" ? raw.publication_year : undefined,
            venue: raw.primary_location?.source?.display_name?.trim() || undefined,
            doi,
            url,
            citedByCount: typeof raw.cited_by_count === "number" ? raw.cited_by_count : undefined,
            matchedQuery: q,
          });
        }
        return hits;
      } catch (err) {
        if (signal?.aborted) return [] as WatchlistHit[];
        if (firstError === null) firstError = err;
        return [] as WatchlistHit[];
      }
    }),
  );

  if (attempted > 0 && succeeded === 0 && firstError !== null && !signal?.aborted) {
    throw firstError;
  }

  const seen = new Set<string>();
  const merged: WatchlistHit[] = [];
  for (const list of perTopicHits) {
    for (const hit of list) {
      if (seen.has(hit.openalexId)) continue;
      seen.add(hit.openalexId);
      merged.push(hit);
    }
  }
  return merged.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
}
