/** 0.9.12: a shared paper's summary is read and written as the item's text. */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { loadTestCore } from "@/lib/test/load-test-core";
import { paperSummaryBodies } from "../infrastructure/paper-summary-bodies";

before(async () => {
  await loadTestCore();
});

const PAPER = { title: "Attention Is All You Need", authors: ["Ashish Vaswani"], year: 2017, venue: "NeurIPS" };

function store(summary: string | undefined, failFirst = 0) {
  const state = { summary, writes: [] as string[], fails: failFirst };
  const papers = {
    getById: async (id: string) => (id === "p1" ? { ...PAPER, summary: state.summary } : null),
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

test("the summary is the body; a missing paper is null", async () => {
  assert.deepEqual(await store("Sum").bodies.getById("p1"), { body: "Sum" });
  assert.equal(await store("Sum").bodies.getById("nope"), null);
});

test("a paper with no summary reads as its title and reference, so a share is never blank", async () => {
  for (const empty of [undefined, "", "  \n"]) {
    const body = (await store(empty).bodies.getById("p1"))!.body;
    assert.match(body, /^# Attention Is All You Need\n\n/);
    assert.match(body, /Vaswani, A\. \(2017\)/);
  }
});

test("bringing in the unchanged title and reference writes nothing over the empty summary", async () => {
  const { state, bodies } = store(undefined);
  const shown = (await bodies.getById("p1"))!.body;
  await bodies.update("p1", { body: shown });
  assert.deepEqual(state.writes, []);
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
