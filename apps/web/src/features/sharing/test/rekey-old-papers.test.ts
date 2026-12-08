/**
 * 0.9.12: a paper shared before the `pap-` prefix lists as a note for its people.
 * The owner's app moves each such paper to a prefixed key on start, so nobody
 * waits for the owner to share it again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rekeyOldPapers } from "../infrastructure/rekey-old-papers";
import { RelaySignedOutError } from "../infrastructure/relay-share-client";

test("each old-keyed paper is re-keyed; one failure is logged and the rest still run", async () => {
  const done: string[] = [];
  const warned: string[] = [];
  await rekeyOldPapers(
    { oldKeyed: async () => ["p1", "p2", "p3"] },
    {
      rekeyPaper: async (id) => {
        if (id === "p2") throw new Error("relay 500");
        done.push(id);
      },
    },
    (e) => warned.push(String(e)),
  );
  assert.deepEqual(done, ["p1", "p3"]);
  assert.deepEqual(warned, ["Error: relay 500"]);
});

test("signed out, nothing is tried and nothing is logged: the next start tries again", async () => {
  const tried: string[] = [];
  const warned: unknown[] = [];
  await rekeyOldPapers(
    { oldKeyed: async () => ["p1", "p2"] },
    {
      rekeyPaper: async (id) => {
        tried.push(id);
        throw new RelaySignedOutError();
      },
    },
    (e) => warned.push(e),
  );
  assert.deepEqual(tried, ["p1"]);
  assert.deepEqual(warned, []);
});

test("an unreadable key map is logged, not thrown", async () => {
  const warned: string[] = [];
  await rekeyOldPapers({ oldKeyed: async () => Promise.reject(new Error("bad map")) }, { rekeyPaper: async () => {} }, (e) =>
    warned.push(String(e)),
  );
  assert.deepEqual(warned, ["Error: bad map"]);
});
