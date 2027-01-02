import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Paper } from "@weaveforge/core";
import {
  extractCitationTokens,
  extractCitedPapers,
  formatReferenceList,
} from "../application/report-bibliography";

const samplePapers: Paper[] = [
  {
    id: "p1",
    title: "Attention Is All You Need",
    authors: ["Ashish Vaswani", "Noam Shazeer"],
    year: 2017,
    venue: "NeurIPS",
    doi: "10.48550/arXiv.1706.03762",
    status: "read",
    tags: [],
    metadata: {},
    bibtex: "@inproceedings{vaswani2017attention,\n  title={Attention Is All You Need}\n}",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "p2",
    title: "Adam: A Method for Stochastic Optimization",
    authors: ["Diederik P. Kingma", "Jimmy Ba"],
    year: 2015,
    venue: "ICLR",
    status: "read",
    tags: [],
    metadata: {},
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "p3",
    title: "Uncited Background Paper",
    authors: ["Someone Else"],
    year: 2020,
    status: "to_read",
    tags: [],
    metadata: {},
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  },
];

describe("report live bibliography extraction", () => {
  it("extracts wikilinks, pandoc [@key], and LaTeX \\cite{...} tokens in order", () => {
    const tokens = extractCitationTokens(
      "We follow [[Attention Is All You Need|Vaswani et al.]] and optimize with [@kingma2015] as in \\cite{vaswani2017attention, kingma2015}.",
    );
    assert.deepEqual(tokens, [
      "Attention Is All You Need",
      "kingma2015",
      "vaswani2017attention",
      "kingma2015",
    ]);
  });

  it("returns only cited papers deduplicated in first-appearance order", () => {
    const cited = extractCitedPapers(
      [
        { title: "Intro", notes: "See [@kingma2015] and [[Attention Is All You Need]]." },
        { title: "Method", notes: "Again \\cite{vaswani2017attention}." },
      ],
      samplePapers,
    );
    assert.deepEqual(
      cited.map((p) => p.id),
      ["p2", "p1"],
    );
  });

  it("formats IEEE and APA reference lists cleanly", () => {
    const ieee = formatReferenceList([samplePapers[0]!], "ieee");
    assert.equal(ieee, '[1] A. Vaswani, N. Shazeer, "Attention Is All You Need," NeurIPS, 2017.');

    const apa = formatReferenceList([samplePapers[0]!], "apa");
    assert.equal(
      apa,
      "Vaswani, A., Shazeer, N. (2017). Attention Is All You Need. *NeurIPS*. https://doi.org/10.48550/arXiv.1706.03762",
    );
  });
});
