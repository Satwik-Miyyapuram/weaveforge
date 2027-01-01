import type { PdfIndexSource } from "@weaveforge/wasm";
import { loadPdfTexts } from "../infrastructure/parts-2";

export interface PdfPassageHit {
  paperId: string;
  paperTitle: string;
  /** 1-based page number inside the PDF. */
  page: number;
  /** Compact snippet centered on the match. */
  snippet: string;
  /** Direct link that opens the paper's PDF reader on the matching page. */
  href: string;
}

/** Loads all cached PDF page texts from IndexedDB for fast client-side Ctrl+K search. */
export async function loadCachedPdfTexts(projectId: string | null = null): Promise<PdfIndexSource[]> {
  try {
    return await loadPdfTexts(projectId);
  } catch {
    return [];
  }
}

/**
 * Searches extracted PDF page text across the library and returns top matching
 * passages with 1-based page numbers and direct reader links.
 */
export function searchPdfPassages(
  sources: readonly PdfIndexSource[],
  query: string,
  paperTitles: ReadonlyMap<string, string>,
  maxHits = 6,
): PdfPassageHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2 || sources.length === 0) return [];
  const terms = q.split(/\s+/).filter((t) => t.length >= 2);
  if (terms.length === 0) return [];

  const hits: PdfPassageHit[] = [];
  for (const source of sources) {
    const title = paperTitles.get(source.paperId);
    if (!title) continue; // only papers belonging to the active project
    for (const page of source.pages) {
      const text = page.text || "";
      if (!text) continue;
      const lower = text.toLowerCase();
      let firstIdx = lower.indexOf(q);
      if (firstIdx < 0) {
        if (!terms.every((t) => lower.includes(t))) continue;
        firstIdx = lower.indexOf(terms[0]!);
      }
      const start = Math.max(0, firstIdx - 48);
      const end = Math.min(text.length, firstIdx + 110);
      const rawSnippet = text.slice(start, end).replace(/\s+/g, " ").trim();
      const snippet = `${start > 0 ? "…" : ""}${rawSnippet}${end < text.length ? "…" : ""}`;
      const pageNum = page.pageIndex + 1;
      hits.push({
        paperId: source.paperId,
        paperTitle: title,
        page: pageNum,
        snippet,
        href: `/reader?paper=${encodeURIComponent(source.paperId)}&page=${page.pageIndex}`,
      });
      if (hits.length >= maxHits) return hits;
    }
  }
  return hits;
}
