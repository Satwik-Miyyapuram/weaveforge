import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PdfIndexSource } from "@weaveforge/wasm";
import { searchPdfPassages } from "../application/pdf-page-search";

describe("Ctrl+K full-text PDF passage search", () => {
  const sources: PdfIndexSource[] = [
    {
      paperId: "p1",
      title: "β-VAE",
      extractedAt: "2027-01-01T00:00:00Z",
      pages: [
        { pageIndex: 0, text: "Introduction to variational autoencoders and representation learning." },
        { pageIndex: 6, text: "We evaluate disentanglement using the Mutual Information Gap (MIG) metric on dSprites." },
      ],
    },
    {
      paperId: "other-project-paper",
      title: "Other Paper",
      extractedAt: "2027-01-01T00:00:00Z",
      pages: [{ pageIndex: 0, text: "Mutual Information Gap in another project." }],
    },
  ];
  const titles = new Map([["p1", "β-VAE"]]);

  it("finds exact page matches only in the active project and builds 1-based page links", () => {
    const hits = searchPdfPassages(sources, "Mutual Information Gap", titles);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.paperId, "p1");
    assert.equal(hits[0]?.page, 7);
    assert.equal(hits[0]?.href, "/reader?paper=p1&page=6");
    assert.match(hits[0]?.snippet ?? "", /Mutual Information Gap/);
  });

  it("supports multi-term matching and ignores 1-char queries", () => {
    assert.equal(searchPdfPassages(sources, "m", titles).length, 0);
    const hits = searchPdfPassages(sources, "disentanglement dSprites", titles);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.page, 7);
  });

  it("uses pre-lowercased lowerPages when provided", () => {
    const cachedSources = [
      {
        ...sources[0]!,
        lowerPages: sources[0]!.pages.map((p) => p.text.toLowerCase()),
      },
    ];
    const hits = searchPdfPassages(cachedSources, "MUTUAL INFORMATION GAP", titles);
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.page, 7);
  });
});
