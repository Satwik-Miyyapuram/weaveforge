import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedPaperCheck } from "@/container/paper-share-check";

test("share state with no signed-in user is unknown, so the check refuses rather than reporting unshared", async () => {
  const check = sharedPaperCheck(async () => [], async () => null);
  await assert.rejects(check("p-1"), /no signed-in user/i);
});

test("a paper with a share row is shared, and one without is not", async () => {
  const lookup = async (id: string) => (id === "p-shared" ? [{ id: "s1" }] : []);
  const check = sharedPaperCheck(lookup, async () => "user-1");
  assert.equal(await check("p-shared"), true);
  assert.equal(await check("p-free"), false);
});
