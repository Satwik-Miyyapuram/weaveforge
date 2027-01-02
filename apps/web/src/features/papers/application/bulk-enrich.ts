import type { Paper } from "@weaveforge/core";
import { normalizeDoi } from "@/lib/export-utils";

export interface EnrichmentProposal {
  paperId: string;
  paperTitle: string;
  patch: {
    year?: number;
    venue?: string;
    doi?: string;
    url?: string;
    openAccessPdf?: string;
  };
  fields: string[];
}

interface OpenAlexWork {
  publication_year?: number;
  doi?: string;
  primary_location?: {
    landing_page_url?: string;
    pdf_url?: string;
    source?: { display_name?: string };
  };
  open_access?: { oa_url?: string };
}

/** Returns papers that are missing at least one key bibliographic field or OA PDF URL. */
export function papersNeedingEnrichment(papers: readonly Paper[]): Paper[] {
  return papers.filter((p) => {
    const hasOa = typeof p.metadata?.["openAccessPdf"] === "string" && Boolean(p.metadata["openAccessPdf"]);
    return !p.year || !p.venue || !p.doi || (!p.url && !hasOa);
  });
}

/** Queries OpenAlex for missing venue, year, DOI, and open-access PDF links. */
export async function lookupEnrichmentForPaper(
  paper: Paper,
  fetchFn: typeof fetch = (...args) => fetch(...args),
  signal?: AbortSignal,
): Promise<EnrichmentProposal | null> {
  if (signal?.aborted) return null;
  let work: OpenAlexWork | null = null;
  const doi = normalizeDoi(paper.doi) || undefined;
  if (doi) {
    const res = await fetchFn(
      `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}?select=publication_year,doi,primary_location,open_access`,
      signal ? { signal } : undefined,
    ).catch(() => null);
    if (signal?.aborted) return null;
    if (res?.ok) work = (await res.json()) as OpenAlexWork;
  }
  if (!work && paper.title.trim()) {
    const res = await fetchFn(
      `https://api.openalex.org/works?search=${encodeURIComponent(paper.title.trim())}&per-page=1&select=publication_year,doi,primary_location,open_access`,
      signal ? { signal } : undefined,
    ).catch(() => null);
    if (signal?.aborted) return null;
    if (res?.ok) {
      const json = (await res.json()) as { results?: OpenAlexWork[] };
      work = json.results?.[0] ?? null;
    }
  }
  if (!work) return null;

  const patch: EnrichmentProposal["patch"] = {};
  const fields: string[] = [];
  if (!paper.year && typeof work.publication_year === "number") {
    patch.year = work.publication_year;
    fields.push(`year (${work.publication_year})`);
  }
  const venue = work.primary_location?.source?.display_name?.trim();
  if (!paper.venue && venue) {
    patch.venue = venue;
    fields.push(`venue (${venue})`);
  }
  const foundDoi = normalizeDoi(work.doi) || undefined;
  if (!paper.doi && foundDoi) {
    patch.doi = foundDoi;
    fields.push("DOI");
  }
  const oaPdf = work.primary_location?.pdf_url || work.open_access?.oa_url || undefined;
  const hasOa = typeof paper.metadata?.["openAccessPdf"] === "string" && Boolean(paper.metadata["openAccessPdf"]);
  if (!hasOa && oaPdf) {
    patch.openAccessPdf = oaPdf;
    fields.push("OA PDF");
  }
  if (!paper.url && (oaPdf || work.primary_location?.landing_page_url)) {
    patch.url = oaPdf || work.primary_location?.landing_page_url || undefined;
    if (patch.url && !fields.includes("OA PDF")) fields.push("URL");
  }

  return fields.length > 0 ? { paperId: paper.id, paperTitle: paper.title, patch, fields } : null;
}
