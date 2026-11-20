import type { NewPaperRelationInput } from "@weaveforge/core";

/** Which kind of related-paper hit: a paper the seed cites is "related", a paper that cites it is "citedBy". */
export type RelatedHitKind = "related" | "citedBy";

/**
 * The relation to record when a related or citing paper is added to the library.
 * "similar" is symmetric, so it runs seed to new; "cites" runs from the citing paper.
 */
export function relationPlanFor(kind: RelatedHitKind, seedId: string, newId: string): NewPaperRelationInput {
  return kind === "citedBy"
    ? { fromPaper: newId, toPaper: seedId, relation: "cites", source: "manual" }
    : { fromPaper: seedId, toPaper: newId, relation: "similar", source: "manual" };
}
