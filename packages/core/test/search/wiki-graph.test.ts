import assert from "node:assert/strict";
import test from "node:test";
import { type WorkspaceSnapshot } from "../../src/index.js";
import * as wasm from "../../../wf-wasm/src/index.ts";
import { rust } from "../../src/shared/rust.js";

// Their TypeScript was removed; the Rust core is the implementation.
// Boundary smoke checks; the graph and PPR edge cases live in wf-core `search` tests.
const { explainArm, personalizedPageRank, relatedByPpr } = wasm;

function snapshot(over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    papers: [], vaultPages: [], readingLists: [], readingListItems: [],
    reportSections: [], experiments: [], milestones: [], logEntries: [],
    relations: [], tags: [], readerAnnotations: [], collectedAt: "2026-08-05T00:00:00.000Z", ...over,
  };
}

const note = (id: string, title: string, body = "") =>
  ({ id, title, body, sortOrder: 0, createdAt: "", updatedAt: "" }) as never;

/** Deterministic PRNG so walk-based assertions are stable. */
function seededRng(seed = 42): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

test("wikilinks become symmetric edges; unresolvable links are dropped", () => {
  const graph = rust().buildWikiGraph(
    snapshot({ vaultPages: [note("a", "Method", "See [[Baselines]] and [[Nothing here]]."), note("b", "Baselines")] }),
  );
  assert.deepEqual(graph.edges.get("note:a"), ["note:b"]);
  assert.deepEqual(graph.edges.get("note:b"), ["note:a"]);
  assert.deepEqual(graph.nodes, ["note:a", "note:b"]);
});

test("degrees and density describe the graph, including the empty case", () => {
  const graph = rust().buildWikiGraph(
    snapshot({ vaultPages: [note("hub", "Hub", "[[A]] [[B]]"), note("a", "A"), note("b", "B"), note("c", "C")] }),
  );
  assert.equal(rust().graphDegrees(graph).get("note:hub"), 2);
  const density = rust().graphDensity(graph);
  assert.equal(density.edges, 2);
  assert.ok(density.largestComponentRatio < 1);
  assert.deepEqual(rust().graphDensity(rust().buildWikiGraph(snapshot())), { nodes: 0, edges: 0, meanDegree: 0, largestComponentRatio: 0 });
});

test("PPR is a seeded distribution and related excludes the seed", () => {
  const graph = rust().buildWikiGraph(
    snapshot({
      vaultPages: [
        note("seed", "Seed", "[[Hub]]"),
        note("hub", "Hub", "[[Leaf1]] [[Leaf2]]"),
        note("l1", "Leaf1"), note("l2", "Leaf2"),
      ],
    }),
  );
  const scores = personalizedPageRank(graph, "note:seed", { rng: seededRng(), numWalks: 2_000 });
  assert.deepEqual([...scores.entries()], [...personalizedPageRank(graph, "note:seed", { rng: seededRng(), numWalks: 2_000 }).entries()]);
  assert.ok(Math.abs([...scores.values()].reduce((sum, n) => sum + n, 0) - 1) < 1e-9);
  assert.equal(personalizedPageRank(graph, "note:missing").size, 0);

  const related = relatedByPpr(graph, "note:seed", 3, { rng: seededRng(), numWalks: 2_000 });
  assert.equal(related[0]!.id, "note:hub");
  assert.ok(!related.some((hit) => hit.id === "note:seed"));
});

// The findRelated cascade (graph, lexical, tags) is tested in Rust: wf-core `search::related`.

test("every arm has an explanation for the UI", () => {
  for (const arm of ["graph", "lexical", "tags", "none"] as const) {
    assert.ok(explainArm(arm).length > 0);
  }
});
