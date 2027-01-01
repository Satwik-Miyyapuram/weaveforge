import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Paper } from "@weaveforge/core";
import { lookupEnrichmentForPaper, papersNeedingEnrichment } from "../application/bulk-enrich";
import { collectAllPaperHighlights, filterHighlights } from "../application/highlights-hub";

const basePaper: Paper = {
  id: "p1",
  title: "Attention Is All You Need",
  authors: ["Ashish Vaswani"],
  status: "read",
  tags: [],
  metadata: {
    annotations: [
      { key: "a1", text: "Self-attention relates different positions of a single sequence.", page: 2, tags: ["attention"] },
    ],
  },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

describe("bulk metadata enricher and cross-paper highlights hub", () => {
  it("detects papers missing metadata and fills them from OpenAlex", async () => {
    assert.equal(papersNeedingEnrichment([basePaper]).length, 1);
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              publication_year: 2017,
              doi: "https://doi.org/10.48550/arXiv.1706.03762",
              primary_location: {
                pdf_url: "https://arxiv.org/pdf/1706.03762.pdf",
                source: { display_name: "NeurIPS" },
              },
            },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const prop = await lookupEnrichmentForPaper(basePaper, mockFetch);
    assert.ok(prop);
    assert.equal(prop.patch.year, 2017);
    assert.equal(prop.patch.venue, "NeurIPS");
    assert.equal(prop.patch.doi, "10.48550/arXiv.1706.03762");
    assert.equal(prop.patch.openAccessPdf, "https://arxiv.org/pdf/1706.03762.pdf");
  });

  it("collects and filters highlights across papers with direct reader links", () => {
    const all = collectAllPaperHighlights([basePaper]);
    assert.equal(all.length, 1);
    assert.equal(all[0]!.href, "/reader?paper=p1&page=1");
    assert.equal(filterHighlights(all, "self-attention", "attention").length, 1);
    assert.equal(filterHighlights(all, "nonexistent").length, 0);
  });
});
