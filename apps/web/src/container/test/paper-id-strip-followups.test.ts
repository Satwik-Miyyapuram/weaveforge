import { test } from "node:test";
import assert from "node:assert/strict";
import { stripFollowups } from "../paper-id-strip-followups";

test("followups: the PDF text index drops the old ids so it rebuilds under the paths", async () => {
  const calls: [string | null, string[]][] = [];
  const done = stripFollowups({ projectId: () => "proj-1", removePdfTexts: async (p, ids) => void calls.push([p, [...ids]]) });
  await done({ "old-1": "a/b.paper.md", "old-2": "c.paper.md" });
  assert.deepEqual(calls, [["proj-1", ["old-1", "old-2"]]]);
});

test("followups: a failing index delete does not throw into the strip pass", async () => {
  const done = stripFollowups({
    projectId: () => null,
    removePdfTexts: async () => {
      throw new Error("idb closed");
    },
  });
  await assert.doesNotReject(done({ x: "y" }));
});
