import type { PaperMetadata, ParsedReference } from "@weaveforge/core";
import type { DiscoverPaperHit } from "@/features/papers/application/discover-papers-parse";

/**
 * Multi-source fastest-wins reference fallback for PDF citation popovers:
 * races Hugging Face Papers, Europe PMC, Crossref, OpenAlex, Semantic Scholar,
 * and arXiv, resolving on the very first matching hit and aborting the rest.
 */
export async function searchReferenceAcrossSources(
  ref: ParsedReference,
): Promise<{ metadata: PaperMetadata; sourceId: string } | null> {
  const cleanRaw = (ref.title || ref.raw || "")
    .replace(/[()[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const query = [cleanRaw, ref.authors[0], ref.year].filter(Boolean).join(" ").trim();
  if (query.length < 3) return null;
  const firstSurname = ref.authors[0]?.trim().split(/\s+/).pop()?.toLowerCase();
  const { searchLiterature } = await import("@/features/papers/application/discover-papers");

  const pickBest = (hits: readonly DiscoverPaperHit[]) => {
    if (hits.length === 0) return null;
    const match = hits.find((h) => {
      const yearOk = !ref.year || !h.year || Math.abs(h.year - ref.year) <= 1;
      const authorOk = !firstSurname || h.authors.some((a) => a.toLowerCase().includes(firstSurname));
      return yearOk && authorOk;
    });
    const best = match ?? hits[0]!;
    return {
      sourceId: best.sources[0] ?? "discover",
      metadata: {
        title: best.title,
        authors: best.authors,
        year: best.year,
        venue: best.venue,
        doi: best.doi,
        arxivId: best.arxivId,
        url: best.url,
        abstract: best.abstract,
      },
    };
  };

  const controller = new AbortController();
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: { metadata: PaperMetadata; sourceId: string } | null) => {
      if (settled) return;
      settled = true;
      controller.abort();
      resolve(val);
    };
    void searchLiterature({
      query,
      yearFrom: ref.year ? ref.year - 1 : undefined,
      limit: 6,
      timeoutMs: 5000,
      signal: controller.signal,
      onPartial: (partial) => {
        const found = pickBest(partial.hits);
        if (found) done(found);
      },
    })
      .then((res) => done(pickBest(res.hits)))
      .catch(() => done(null));
  });
}
