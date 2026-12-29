import { test } from "node:test";
import assert from "node:assert/strict";
import type { PaperSummary } from "@weaveforge/core";
import {
  dedupeAndMatchLibrary,
  fetchDiscoverNeighbours,
  filterAndSortDiscoverHits,
  normalizeArxivKey,
  normalizeDoiKey,
  normalizeTitleKey,
  openAlexWorkToHit,
  parseArxivAtomFeed,
  reconstructOpenAlexAbstract,
  searchLiterature,
  semanticScholarPaperToHit,
  type DiscoverPaperHit,
} from "../application/discover-papers";

const SAMPLE_ARXIV_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <id>http://arxiv.org/abs/1706.03762v7</id>
    <published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All
      You Need</title>
    <summary>The dominant sequence transduction models are based on complex recurrent networks.</summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <arxiv:primary_category term="cs.CL"/>
    <arxiv:doi>10.48550/arXiv.1706.03762</arxiv:doi>
  </entry>
</feed>`;

function makeSummary(partial: Partial<PaperSummary> & { id: string; title: string }): PaperSummary {
  return {
    authors: [],
    status: "to_read",
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

test("normalizes DOIs, arXiv IDs, titles, and OpenAlex inverted abstracts", () => {
  assert.equal(normalizeDoiKey("https://doi.org/10.1145/3592979 "), "10.1145/3592979");
  assert.equal(normalizeDoiKey("DOI:10.48550/ARXIV.1706.03762"), "10.48550/arxiv.1706.03762");
  assert.equal(normalizeArxivKey("https://arxiv.org/abs/1706.03762v7"), "1706.03762");
  assert.equal(normalizeArxivKey("arXiv:2305.12345v2.pdf"), "2305.12345");
  assert.equal(normalizeTitleKey("Attention Is All You Need!"), "attention is all you need");
  assert.equal(
    reconstructOpenAlexAbstract({ We: [0], propose: [1], transformers: [2] }),
    "We propose transformers",
  );
});

test("parses arXiv Atom XML feed into normalized hits with PDF URL", () => {
  const hits = parseArxivAtomFeed(SAMPLE_ARXIV_XML);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.title, "Attention Is All You Need");
  assert.equal(hits[0]!.arxivId, "1706.03762");
  assert.equal(hits[0]!.year, 2017);
  assert.equal(hits[0]!.venue, "arXiv (cs.CL)");
  assert.equal(hits[0]!.pdfUrl, "https://arxiv.org/pdf/1706.03762");
  assert.deepEqual(hits[0]!.authors, ["Ashish Vaswani", "Noam Shazeer"]);
});

test("deduplicates across OpenAlex, Semantic Scholar, and arXiv and tags library matches", () => {
  const oa = openAlexWorkToHit({
    title: "Attention Is All You Need",
    doi: "https://doi.org/10.48550/arxiv.1706.03762",
    publication_year: 2017,
    cited_by_count: 120000,
    authorships: [{ author: { display_name: "Ashish Vaswani" } }],
    primary_location: { source: { display_name: "NeurIPS" } },
  })!;
  const s2 = semanticScholarPaperToHit({
    title: "Attention is All you Need",
    year: 2017,
    venue: "NeurIPS",
    citationCount: 125000,
    tldr: { text: "Introduces the Transformer architecture." },
    externalIds: { ArXiv: "1706.03762" },
    openAccessPdf: { url: "https://arxiv.org/pdf/1706.03762" },
  })!;
  const arxiv = parseArxivAtomFeed(SAMPLE_ARXIV_XML)[0]!;

  const library = [
    makeSummary({ id: "lib-attn", title: "Attention Is All You Need", arxivId: "1706.03762v2" }),
  ];

  const deduped = dedupeAndMatchLibrary([oa, s2, arxiv], library);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0]!.inLibraryId, "lib-attn");
  assert.equal(deduped[0]!.citationCount, 125000);
  assert.equal(deduped[0]!.tldr, "Introduces the Transformer architecture.");
  assert.equal(deduped[0]!.pdfUrl, "https://arxiv.org/pdf/1706.03762");
  assert.deepEqual(deduped[0]!.sources.sort(), ["arxiv", "openalex", "semantic-scholar"]);
});

test("filters by year and open-access PDF and sorts by citations or newest", () => {
  const hits: DiscoverPaperHit[] = [
    { key: "1", title: "Older Paywalled", authors: [], year: 2019, citationCount: 500, sources: ["openalex"] },
    { key: "2", title: "New OA", authors: [], year: 2025, citationCount: 40, pdfUrl: "https://a.org/2.pdf", sources: ["arxiv"] },
    { key: "3", title: "Mid OA High Cite", authors: [], year: 2023, citationCount: 900, pdfUrl: "https://a.org/3.pdf", sources: ["openalex", "arxiv"] },
  ];

  const oaSince2022 = filterAndSortDiscoverHits(hits, { yearFrom: 2022, openAccessOnly: true, sort: "citations" });
  assert.deepEqual(oaSince2022.map((h) => h.key), ["3", "2"]);

  const newest = filterAndSortDiscoverHits(hits, { sort: "newest" });
  assert.deepEqual(newest.map((h) => h.key), ["2", "3", "1"]);
});

test("searchLiterature merges parallel sources and gracefully falls back on Semantic Scholar 429", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("openalex")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "FlashAttention: Fast and Memory-Efficient Exact Attention",
              doi: "https://doi.org/10.48550/arxiv.2205.14135",
              publication_year: 2022,
              cited_by_count: 4200,
              open_access: { oa_url: "https://arxiv.org/pdf/2205.14135" },
              authorships: [{ author: { display_name: "Tri Dao" } }],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("semantic-scholar")) {
      return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
    }
    return new Response(SAMPLE_ARXIV_XML, { status: 200, headers: { "content-type": "application/atom+xml" } });
  };

  const result = await searchLiterature({
    query: "attention",
    fetchFn: fakeFetch,
    openAlexBaseUrl: "https://mock.openalex/works",
    s2BaseUrl: "https://mock.semantic-scholar/graph/v1",
    arxivBaseUrl: "https://mock.arxiv/api/arxiv",
  });

  assert.equal(result.hits.length, 2);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /Semantic Scholar/);
});

test("searchLiterature throws when every source fails", async () => {
  const failingFetch: typeof fetch = async () => new Response("down", { status: 503 });
  await assert.rejects(
    () =>
      searchLiterature({
        query: "diffusion",
        fetchFn: failingFetch,
        openAlexBaseUrl: "https://mock.openalex/works",
        s2BaseUrl: "https://mock.semantic-scholar/graph/v1",
        arxivBaseUrl: "https://mock.arxiv/api/arxiv",
      }),
    /Could not reach/,
  );
});

test("fetchDiscoverNeighbours falls back to OpenAlex when Semantic Scholar fails", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("semantic-scholar")) {
      return new Response("throttled", { status: 429 });
    }
    if (url.includes("/doi:")) {
      return new Response(JSON.stringify({ id: "https://openalex.org/W12345" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        results: [
          {
            title: "BERT: Pre-training of Deep Bidirectional Transformers",
            doi: "https://doi.org/10.18653/v1/N19-1423",
            publication_year: 2019,
            cited_by_count: 95000,
            authorships: [{ author: { display_name: "Jacob Devlin" } }],
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const neighbours = await fetchDiscoverNeighbours(
    { title: "Attention Is All You Need", arxivId: "1706.03762" },
    "citedBy",
    [],
    {
      fetchFn: fakeFetch,
      s2BaseUrl: "https://mock.semantic-scholar/graph/v1",
      openAlexBaseUrl: "https://mock.openalex/works",
    },
  );

  assert.equal(neighbours.length, 1);
  assert.equal(neighbours[0]!.title, "BERT: Pre-training of Deep Bidirectional Transformers");
});
