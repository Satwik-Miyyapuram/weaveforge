import type { NewPaperRelationInput } from "@weaveforge/core";
import { relationPlanFor, type RelatedHitKind } from "./related-relation";

/** A paper found by "Find related papers" or "Cited by". */
export type RelatedHit = {
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  arxivId?: string;
  url?: string;
  abstract?: string;
  citationCount?: number;
};

export interface RelatedAddDeps {
  addManual: (input: {
    title: string;
    authors: string[];
    year?: number;
    doi?: string;
    arxivId?: string;
    url?: string;
    abstract?: string;
  }) => Promise<{ id: string }>;
  addRelation: (plan: NewPaperRelationInput) => Promise<unknown>;
}

/** Adds one hit to the library and links it to the seed. The link is a convenience: its failure keeps the paper. */
export async function addRelatedHit(deps: RelatedAddDeps, kind: RelatedHitKind, seedId: string, hit: RelatedHit): Promise<void> {
  const added = await deps.addManual({
    title: hit.title,
    authors: hit.authors,
    year: hit.year,
    doi: hit.doi,
    arxivId: hit.arxivId,
    url: hit.url,
    abstract: hit.abstract,
  });
  await deps.addRelation(relationPlanFor(kind, seedId, added.id)).catch(() => undefined);
}

/** "Add all": one at a time, so a failure stops only that paper. */
export async function addRelatedHits(
  deps: RelatedAddDeps,
  kind: RelatedHitKind,
  seedId: string,
  hits: readonly RelatedHit[],
): Promise<{ added: RelatedHit[]; failed: RelatedHit[] }> {
  const added: RelatedHit[] = [];
  const failed: RelatedHit[] = [];
  for (const hit of hits) {
    try {
      await addRelatedHit(deps, kind, seedId, hit);
      added.push(hit);
    } catch {
      failed.push(hit);
    }
  }
  return { added, failed };
}
