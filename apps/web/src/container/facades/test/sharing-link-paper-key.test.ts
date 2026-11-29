import assert from "node:assert/strict";
import { test } from "node:test";

import { SharingFacade } from "../sharing";

/** Paper keys that name a stamped uuid, recording what each call was asked. */
function fakeKeys(log: string[]) {
  return {
    shareKey: async (ref: string) => (log.push(`stamp ${ref}`), `uuid-of-${ref}`),
    shareKeyOf: async (ref: string) => (log.push(`read ${ref}`), `uuid-of-${ref}`),
  };
}

function facade(log: string[], paperKeys: ReturnType<typeof fakeKeys> | null) {
  return new SharingFacade({
    createShareLink: { execute: async (i: { resourceId: string }) => (log.push(`create ${i.resourceId}`), { linkId: "l", urlToken: "t" }) },
    redeemShareLink: null,
    manageShareLinks: { listForResource: async (_type: string, id: string) => (log.push(`list ${id}`), []) },
    revokeShareLink: null,
    session: { requireUserId: async () => "u1" },
    paperKeys,
  } as never);
}

test("a share link on an id-less paper is keyed by its stamped uuid, not its path", async () => {
  const log: string[] = [];
  const f = facade(log, fakeKeys(log));
  await f.createShareLink({ resourceType: "paper", resourceId: "thesis/papers/alpha.paper.md" });
  assert.deepEqual(log, [
    "stamp thesis/papers/alpha.paper.md",
    "create uuid-of-thesis/papers/alpha.paper.md",
  ]);
});

test("listing share links on a paper reads under its key without stamping", async () => {
  const log: string[] = [];
  const f = facade(log, fakeKeys(log));
  await f.listShareLinks("paper", "thesis/papers/alpha.paper.md");
  assert.deepEqual(log, ["read thesis/papers/alpha.paper.md", "list uuid-of-thesis/papers/alpha.paper.md"]);
});

test("a note share link passes its id through and never touches paper keys", async () => {
  const log: string[] = [];
  const f = facade(log, fakeKeys(log));
  await f.createShareLink({ resourceType: "vault_page", resourceId: "note-1" });
  assert.deepEqual(log, ["create note-1"]);
});

test("without paper keys (the PostgREST build) a paper id passes through unchanged", async () => {
  const log: string[] = [];
  const f = facade(log, null);
  await f.createShareLink({ resourceType: "paper", resourceId: "p-1" });
  assert.deepEqual(log, ["create p-1"]);
});
