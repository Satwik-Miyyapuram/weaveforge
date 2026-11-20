/** Adding a related paper records a relation to the seed, pointing the right way for each kind. */
import assert from "node:assert/strict";
import test from "node:test";
import { relationPlanFor } from "../ui/related-relation";

test("a related paper is a similar link from the seed to the new paper", () => {
  assert.deepEqual(relationPlanFor("related", "seed", "new"), {
    fromPaper: "seed",
    toPaper: "new",
    relation: "similar",
    source: "manual",
  });
});

test("a paper that cites the seed is a cites link from the new paper to the seed", () => {
  assert.deepEqual(relationPlanFor("citedBy", "seed", "new"), {
    fromPaper: "new",
    toPaper: "seed",
    relation: "cites",
    source: "manual",
  });
});
