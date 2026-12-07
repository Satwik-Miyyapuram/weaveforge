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

test("a note's session carries its own bring-in; without one the session has none", () => {
  const bound: string[] = [];
  const bringIn = (id: string) => {
    bound.push(id);
    return { plan: async () => null, apply: async () => {} };
  };
  const relay = { origin: "https://relay", token: async () => "t", keys: { find: async () => null } };
  const facade = new CollabFacade({ ...base, relay: { ...relay, bringIn } } as never);
  assert.ok(facade.collabSession("vault_page", "Thesis/Idea.md").relay?.bringIn);
  assert.deepEqual(bound, ["Thesis/Idea.md"]);
  assert.equal(new CollabFacade({ ...base, relay } as never).collabSession("vault_page", "n1").relay?.bringIn, undefined);
});

test("without a relay no session has one", () => {
  const facade = new CollabFacade(base as never);
  assert.equal(facade.collabSession("vault_page", "n1").relay, undefined);
});

test("files mode: a personal type with no relay is local (no Realtime channel); a live-share type is not", () => {
  const facade = new CollabFacade({ ...base, liveTypes: ["experiment"] } as never);
  const note = facade.collabSession("vault_page", "n1");
  assert.equal(note.relay, undefined);
  assert.equal(note.local, true);
  assert.equal(facade.collabSession("experiment", "e1").local, undefined);
});

test("outside files mode no session is local", () => {
  const facade = new CollabFacade(base as never);
  assert.equal(facade.collabSession("vault_page", "n1").local, undefined);
});

test("0.9.12: a paper's summary session carries the relay under the paper's own key and bring-in", async () => {
  const bound: string[] = [];
  const facade = new CollabFacade({
    ...base,
    liveTypes: [],
    relay: {
      origin: "https://relay",
      token: async () => "t",
      keys: { find: async (id: string) => `note-${id}` },
      papers: {
        keys: { find: async (id: string) => `paper-${id}` },
        bringIn: (id: string) => {
          bound.push(id);
          return { plan: async () => null, apply: async () => {} };
        },
      },
    },
  } as never);
  const paper = facade.collabSession("paper", "p1");
  assert.equal(await paper.relay?.shareKey(), "paper-p1");
  assert.ok(paper.relay?.bringIn);
  assert.deepEqual(bound, ["p1"]);
  assert.equal(await facade.collabSession("vault_page", "p1").relay?.shareKey(), "note-p1");
});

test("without paper keys a paper session stays local", () => {
  const relay = { origin: "https://relay", token: async () => "t", keys: { find: async () => null } };
  const paper = new CollabFacade({ ...base, liveTypes: [], relay } as never).collabSession("paper", "p1");
  assert.equal(paper.relay, undefined);
  assert.equal(paper.local, true);
});
