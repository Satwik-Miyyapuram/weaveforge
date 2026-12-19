/**
 * The search keeps PDF text in memory only while the semantic arm needs it for
 * embedding; otherwise it reads the text back from storage when asked.
 */
import { emptyWorkspaceSnapshot as snapshot } from "@core-test/workspace-snapshot";
import assert from "node:assert/strict";
import test, { before } from "node:test";
import type { WorkspaceSnapshot } from "@weaveforge/core";
import type { PdfIndexSource } from "@weaveforge/wasm";
import { WorkspaceSearch } from "@/features/search/application/workspace-search";
import { loadTestCore } from "@/lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

const paper = (id: string, title: string) =>
  ({
    id,
    title,
    authors: [],
    status: "to_read",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
  }) as unknown as WorkspaceSnapshot["papers"][number];

function pdf(paperId: string, pages: string[]): PdfIndexSource {
  return {
    paperId,
    title: `Paper ${paperId}`,
    pages: pages.map((text, pageIndex) => ({ pageIndex, text })),
    extractedAt: "2026-03-01T00:00:00.000Z",
  };
}

function searchFor(over: Partial<WorkspaceSnapshot> = {}): WorkspaceSearch {
  return new WorkspaceSearch({
    snapshot: async () => snapshot(over),
    projectId: () => "p1",
  });
}

const LONG = (word: string) => `${word} `.repeat(60);

test("with the semantic arm off, PDF text is not held: it comes back from storage", async () => {
  // No storage here, so a projection can only show text the class kept in memory.
  const search = searchFor({ papers: [paper("pa1", "Attention")] });
  await search.ensure();
  search.indexPdf(pdf("pa1", [LONG("photosynthesis")]));
  assert.equal(search.search("photosynthesis").length, 1, "still searchable");

  const corpus = await search.projectionForSemantic();
  assert.ok(!corpus.some((doc) => doc.kind === "pdf"), "no second copy was kept");
});

test("switching the semantic arm off releases the PDF texts it held", async () => {
  const search = searchFor({ papers: [paper("pa1", "Attention")] });
  await search.ensure();
  await search.projectionForSemantic();
  search.indexPdf(pdf("pa1", [LONG("photosynthesis")]));

  search.setSemanticIndex(null);

  const corpus = await search.projectionForSemantic();
  assert.ok(!corpus.some((doc) => doc.kind === "pdf"));
});
