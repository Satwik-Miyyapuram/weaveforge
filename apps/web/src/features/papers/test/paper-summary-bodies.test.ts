/** 0.9.12: a shared paper's summary is read and written as the item's text. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { paperSummaryBodies } from "../infrastructure/paper-summary-bodies";

function store(summary: string | undefined, failFirst = 0) {
  const state = { summary, writes: [] as string[], fails: failFirst };
  const papers = {
    getById: async (id: string) => (id === "p1" ? { summary: state.summary } : null),
    replaceSummary: async (_id: string, expected: string | undefined, next: string, at: string) => {
      if (state.fails > 0) {
        state.fails -= 1;
        return false;
      }
      assert.equal(expected, state.summary);
      state.summary = next || undefined;
      state.writes.push(`${next}@${at}`);
      return true;
    },
  };
  return { state, bodies: paperSummaryBodies(papers, () => new Date(0)) };
}

test("the summary is the body; a paper with none reads as empty, a missing paper as null", async () => {
  assert.deepEqual(await store("Sum").bodies.getById("p1"), { body: "Sum" });
  assert.deepEqual(await store(undefined).bodies.getById("p1"), { body: "" });
  assert.equal(await store("Sum").bodies.getById("nope"), null);
});

test("an update writes the summary against what was read", async () => {
  const { state, bodies } = store("old");
  await bodies.update("p1", { body: "new" });
  assert.deepEqual(state.writes, ["new@1970-01-01T00:00:00.000Z"]);
});

test("a file changed under the write is read again and retried", async () => {
  const { state, bodies } = store("old", 2);
  await bodies.update("p1", { body: "new" });
  assert.equal(state.summary, "new");
});

test("a file that keeps changing, or a missing paper, fails instead of writing", async () => {
  await assert.rejects(store("old", 99).bodies.update("p1", { body: "new" }), /kept changing/);
  await assert.rejects(store("old").bodies.update("nope", { body: "new" }), /not found/);
});
