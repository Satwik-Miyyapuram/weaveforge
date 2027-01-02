import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fetchCitationSnowball,
  filterExistingPapers,
  parseOpenAlexWork,
} from "../application/citation-snowball";

describe("citation snowballing helper", () => {
  it("parses OpenAlex works and filters papers already in the library", () => {
    const parsed = parseOpenAlexWork({
      id: "https://openalex.org/W2963403868",
      display_name: "Attention Is All You Need",
      publication_year: 2017,
      doi: "https://doi.org/10.48550/arXiv.1706.03762",
      cited_by_count: 120000,
      authorships: [{ author: { display_name: "Ashish Vaswani" } }],
      primary_location: { pdf_url: "https://arxiv.org/pdf/1706.03762.pdf" },
    });
    assert.ok(parsed);
    assert.equal(parsed.openalexId, "W2963403868");
    assert.equal(parsed.doi, "10.48550/arxiv.1706.03762");
    assert.deepEqual(parsed.authors, ["Ashish Vaswani"]);

    const remaining = filterExistingPapers(
      [
        parsed,
        {
          openalexId: "W999",
          title: "BERT: Pre-training of Deep Bidirectional Transformers",
          authors: ["Jacob Devlin"],
          year: 2019,
        },
      ],
      [{ title: "Attention Is All You Need", doi: "10.48550/arXiv.1706.03762" }],
    );
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]!.openalexId, "W999");
  });

  it("fetches references and cited-by works from OpenAlex via DOI", async () => {
    const calls: string[] = [];
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/works/https://doi.org/")) {
        return new Response(
          JSON.stringify({
            id: "https://openalex.org/W100",
            display_name: "Seed Paper",
            referenced_works: ["https://openalex.org/W101"],
          }),
          { status: 200 },
        );
      }
      if (url.includes("openalex_id:W101")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: "https://openalex.org/W101",
                display_name: "Foundational Ref",
                publication_year: 2015,
                cited_by_count: 500,
                authorships: [{ author: { display_name: "Ada Lovelace" } }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "https://openalex.org/W202",
              display_name: "Follow-up Study",
              publication_year: 2024,
              cited_by_count: 42,
              authorships: [{ author: { display_name: "Grace Hopper" } }],
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await fetchCitationSnowball(
      { title: "Seed Paper", doi: "10.1000/seed", arxivId: undefined },
      [{ title: "Seed Paper", doi: "10.1000/seed" }],
      { fetchFn: mockFetch, limit: 5 },
    );

    assert.equal(calls.length, 3);
    assert.equal(result.references.length, 1);
    assert.equal(result.references[0]!.title, "Foundational Ref");
    assert.equal(result.citedBy.length, 1);
    assert.equal(result.citedBy[0]!.title, "Follow-up Study");
  });

  it("forwards AbortSignal to fetchFn and rejects when aborted", async () => {
    const ac = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const mockFetch = (async (_input: string | URL, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      ac.abort();
      throw new DOMException("Aborted", "AbortError");
    }) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        fetchCitationSnowball(
          { title: "Seed", doi: "doi:10.1000/abc", arxivId: undefined },
          [],
          { fetchFn: mockFetch, signal: ac.signal },
        ),
      /AbortError/,
    );
    assert.equal(seenSignal, ac.signal);
  });
});
