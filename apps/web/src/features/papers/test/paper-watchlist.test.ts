import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fetchWatchlistHits, type WatchlistTopic } from "../application/paper-watchlist";

describe("automated paper watchlist feed", () => {
  it("fetches newest papers from OpenAlex and filters existing library and dismissed papers", async () => {
    const topics: WatchlistTopic[] = [
      {
        id: "t1",
        query: "disentangled representations",
        createdAt: "2027-01-01T00:00:00Z",
        dismissedIds: ["W300"],
      },
    ];
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              id: "https://openalex.org/W100",
              display_name: "Already In Library",
              publication_year: 2026,
              doi: "https://doi.org/10.1000/existing",
              authorships: [{ author: { display_name: "A. Author" } }],
            },
            {
              id: "https://openalex.org/W300",
              display_name: "Dismissed Paper",
              publication_year: 2026,
              authorships: [{ author: { display_name: "B. Author" } }],
            },
            {
              id: "https://openalex.org/W500",
              display_name: "Causal Disentanglement in 2027 World Models",
              publication_year: 2027,
              doi: "https://doi.org/10.1000/new-2027",
              cited_by_count: 14,
              authorships: [{ author: { display_name: "Elena Vance" } }],
              primary_location: {
                pdf_url: "https://arxiv.org/pdf/2701.00001.pdf",
                source: { display_name: "ICLR" },
              },
            },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const hits = await fetchWatchlistHits(
      topics,
      [{ title: "Already In Library", doi: "10.1000/existing" }],
      { fetchFn: mockFetch },
    );

    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.openalexId, "W500");
    assert.equal(hits[0]!.venue, "ICLR");
    assert.equal(hits[0]!.matchedQuery, "disentangled representations");
  });

  it("surfaces errors instead of returning empty results when all topic queries fail", async () => {
    const topics: WatchlistTopic[] = [
      { id: "t1", query: "causal world models", createdAt: "2027-01-01T00:00:00Z", dismissedIds: [] },
    ];
    const failingFetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    await assert.rejects(
      () => fetchWatchlistHits(topics, [], { fetchFn: failingFetch }),
      /Failed to fetch/,
    );
  });
});
