/** 0.9.8 files mode: only notes get a relay session, keyed by the note's share key. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { CollabFacade } from "@/container/facades/collab";

const base = { crdtStore: {}, crdtSnapshotStore: { getSnapshotUpto: async () => 0 }, db: {}, session: {}, projectId: () => null };

test("a note's session carries the relay and reads its share key; other types do not", async () => {
  const facade = new CollabFacade({
    ...base,
    relay: { origin: "https://relay", token: async () => "t", keys: { find: async (id: string) => `key-${id}` } },
  } as never);
  const note = facade.collabSession("vault_page", "n1");
  assert.equal(note.relay?.origin, "https://relay");
  assert.equal(await note.relay?.shareKey(), "key-n1");
  assert.equal(facade.collabSession("experiment", "e1").relay, undefined);
});

test("without a relay no session has one", () => {
  const facade = new CollabFacade(base as never);
  assert.equal(facade.collabSession("vault_page", "n1").relay, undefined);
});
