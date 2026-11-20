/** P22: "Add all" adds every found paper and links each to the seed; one failure does not stop the rest. */
import assert from "node:assert/strict";
import test from "node:test";
import type { NewPaperRelationInput } from "@weaveforge/core";
import { addRelatedHit, addRelatedHits, type RelatedHit } from "../ui/related-add";

const hit = (title: string): RelatedHit => ({ title, authors: ["A"], year: 2020 });

function fakeDeps(failTitles: string[] = [], failRelation = false) {
  const papers: string[] = [];
  const relations: NewPaperRelationInput[] = [];
  return {
    papers,
    relations,
    deps: {
      addManual: async (input: { title: string }) => {
        if (failTitles.includes(input.title)) throw new Error("offline");
        papers.push(input.title);
        return { id: `id-${input.title}` };
      },
      addRelation: async (plan: NewPaperRelationInput) => {
        if (failRelation) throw new Error("no graph");
        relations.push(plan);
      },
    },
  };
}

test("one hit is added and linked as similar to the seed", async () => {
  const f = fakeDeps();
  await addRelatedHit(f.deps, "related", "seed", hit("X"));
  assert.deepEqual(f.papers, ["X"]);
  assert.deepEqual(f.relations, [{ fromPaper: "seed", toPaper: "id-X", relation: "similar", source: "manual" }]);
});

test("a failed link does not undo the added paper", async () => {
  const f = fakeDeps([], true);
  await addRelatedHit(f.deps, "citedBy", "seed", hit("X"));
  assert.deepEqual(f.papers, ["X"]);
});

test("add all adds each hit in order and reports the ones that failed", async () => {
  const f = fakeDeps(["B"]);
  const result = await addRelatedHits(f.deps, "citedBy", "seed", [hit("A"), hit("B"), hit("C")]);
  assert.deepEqual(f.papers, ["A", "C"]);
  assert.deepEqual(result.added.map((h) => h.title), ["A", "C"]);
  assert.deepEqual(result.failed.map((h) => h.title), ["B"]);
  assert.equal(f.relations[0]!.relation, "cites");
});
