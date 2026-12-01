import assert from "node:assert/strict";
import { test } from "node:test";

import { keyedCreateShareLink, keyedManageShareLinks } from "../share-link-paper-keys";

/** Paper keys that name a stamped uuid, recording what each call was asked. */
function fakeKeys(log: string[]) {
  return {
    shareKey: async (ref: string) => (log.push(`stamp ${ref}`), `uuid-of-${ref}`),
    shareKeyOf: async (ref: string) => (log.push(`read ${ref}`), `uuid-of-${ref}`),
  };
}

const recorder = (log: string[]) => ({
  execute: async (i: { resourceType: string; resourceId: string }) => (log.push(`create ${i.resourceId}`), { linkId: "l", urlToken: "t" }),
});

test("a share link on an id-less paper is keyed by its stamped uuid, not its path", async () => {
  const log: string[] = [];
  const create = keyedCreateShareLink(recorder(log), fakeKeys(log));
  await create.execute({ ownerId: "u1", resourceType: "paper", resourceId: "thesis/papers/alpha.paper.md" });
  assert.deepEqual(log, ["stamp thesis/papers/alpha.paper.md", "create uuid-of-thesis/papers/alpha.paper.md"]);
});

test("listing share links on a paper reads under its key without stamping", async () => {
  const log: string[] = [];
  const list = keyedManageShareLinks(
    { listForResource: async (_t: string, id: string) => (log.push(`list ${id}`), []) },
    fakeKeys(log),
  );
  await list.listForResource("paper", "thesis/papers/alpha.paper.md");
  assert.deepEqual(log, ["read thesis/papers/alpha.paper.md", "list uuid-of-thesis/papers/alpha.paper.md"]);
});

test("a note share link passes its id through and never touches paper keys", async () => {
  const log: string[] = [];
  const create = keyedCreateShareLink(recorder(log), fakeKeys(log));
  await create.execute({ ownerId: "u1", resourceType: "vault_page", resourceId: "note-1" });
  assert.deepEqual(log, ["create note-1"]);
});

test("without paper keys (the PostgREST build) a paper id passes through unchanged", async () => {
  const log: string[] = [];
  const create = keyedCreateShareLink(recorder(log), null);
  await create.execute({ ownerId: "u1", resourceType: "paper", resourceId: "p-1" });
  assert.deepEqual(log, ["create p-1"]);
});
