/**
 * Relay notes on /shared: a received note lists read-only under its share key with
 * no title here (the screen names it), and it never reaches the org readers (its
 * key is not a row id). An org share of the same type still reads normally.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { LoadSharedWithMeScreenUseCase } from "@/features/sharing/application/parts";
import type { ISharedReader, SharedItem } from "@/features/sharing/domain/shared-reader";
import type { Share, ShareableType } from "@weaveforge/core";

const relay = (key: string): Share => ({
  id: `relay:g-${key}`,
  ownerId: "owner",
  recipientId: "me",
  resourceType: "vault_page",
  resourceId: key,
  access: "edit",
  createdAt: "",
});

const orgPage = (id: string): Share => ({
  id: `s-${id}`,
  ownerId: "owner",
  recipientId: "me",
  resourceType: "vault_page",
  resourceId: id,
  access: "view",
  createdAt: "2026-11-23T00:00:00Z",
});

const noRows = { getById: async () => null, listByIds: async () => [] } as never;

function useCase(
  shares: Share[],
  read: (kind: ShareableType, ids: string[]) => SharedItem[],
  received: Share[] | null | "unreachable" = [],
  feeds: Record<string, unknown> = {},
) {
  const sharedReader: ISharedReader = {
    async read(kind, ids) {
      return read(kind, ids);
    },
  };
  return new LoadSharedWithMeScreenUseCase({
    sharing: { listSharedWithMe: async () => shares } as never,
    members: { listDirectory: async () => [] } as never,
    sharedReader,
    papers: noRows,
    experiments: noRows,
    vaultPages: noRows,
    readingLists: noRows,
    receivedRelayNotes: async () => received,
    readSharedExperiment: async (key) => (feeds[key] ?? null) as never,
  });
}

test("a received relay note lists read-only under its share key, untitled for the screen to name", async () => {
  const seen: { kind: ShareableType; ids: string[] }[] = [];
  const data = await useCase([], (kind, ids) => {
    seen.push({ kind, ids });
    return [];
  }, [relay("key-a")]).execute();
  assert.deepEqual(data.items, [
    {
      id: "key-a",
      kind: "vault_page",
      title: "",
      status: "",
      ownerId: "owner",
      canComment: false,
      relayKey: "key-a",
      relayAccess: "edit",
    },
  ]);
  // The relay note never reaches the org vault-page reader.
  assert.ok(seen.every((call) => call.ids.length === 0), JSON.stringify(seen));
});

test("a relay share names its sharer when the relay knew the name (the directory may not: other lab)", async () => {
  const named: Share = { ...relay("key-a"), ownerName: "Prof Owner" };
  const data = await useCase([], () => [], [named, relay("key-b")]).execute();
  assert.equal(data.items.find((i) => i.id === "key-a")?.ownerName, "Prof Owner");
  assert.equal("ownerName" in data.items.find((i) => i.id === "key-b")!, false);
});

test("the screen falls back to the relay's name before \"Member\"", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../ui/shared-with-me-screen.tsx", import.meta.url), "utf8");
  assert.match(src, /nameOf\.get\(ownerId\) \?\? list\.find\(\(it\) => it\.ownerName\)\?\.ownerName \?\? "Member"/);
});

test("org vault pages still read through the org reader next to a relay note", async () => {
  const data = await useCase([orgPage("n1")], (kind, ids) =>
    kind === "vault_page"
      ? ids.map((id) => ({ id, kind, title: `t-${id}`, status: "", ownerId: "owner" }))
      : [],
  [relay("key-a")]).execute();
  const keys = data.items.map((i) => `${i.relayKey ?? "org"}:${i.id}`).sort();
  assert.deepEqual(keys, ["key-a:key-a", "org:n1"]);
});

test("relay notes alone list without any org read", async () => {
  const seen: string[] = [];
  const data = await useCase([], (kind) => {
    seen.push(kind);
    return [];
  }, [relay("key-a")]).execute();
  assert.equal(data.items.length, 1);
  assert.deepEqual(seen, []);
});

test("a relay that did not answer (null) reports relayReached false; an answer with no notes reports true", async () => {
  const unanswered = await useCase([orgPage("n1")], (kind, ids) =>
    kind === "vault_page" ? ids.map((id) => ({ id, kind, title: "t", status: "", ownerId: "owner" })) : [],
  null).execute();
  assert.equal(unanswered.relayReached, false);
  const answeredEmpty = await useCase([], () => [], []).execute();
  assert.equal(answeredEmpty.relayReached, true);
  const answeredWithNote = await useCase([], () => [], [relay("key-a")]).execute();
  assert.equal(answeredWithNote.relayReached, true);
});

test("an unreachable relay reports relayDown, with or without org shares; no answer is not down", async () => {
  const read = (kind: ShareableType, ids: string[]) =>
    kind === "vault_page" ? ids.map((id) => ({ id, kind, title: "t", status: "", ownerId: "owner" })) : [];
  const down = await useCase([orgPage("n1")], read, "unreachable").execute();
  assert.deepEqual([down.relayDown, down.relayReached, down.items.length], [true, false, 1]);
  const downEmpty = await useCase([], () => [], "unreachable").execute();
  assert.deepEqual([downEmpty.relayDown, downEmpty.relayReached], [true, false]);
  const unanswered = await useCase([], () => [], null).execute();
  assert.equal(unanswered.relayDown, false);
  const answered = await useCase([], () => [], []).execute();
  assert.equal(answered.relayDown, false);
});

test("a received experiment snapshot lists read-only with its feed's content; a feed that can't be read is left out", async () => {
  const exp = { id: "e1", name: "Run 1", status: "done", config: {}, metrics: { acc: 0.9 }, artifacts: [], createdAt: "t" };
  const shared = (key: string): Share => ({ ...relay(key), resourceType: "experiment", access: "view" });
  const data = await useCase([], () => [], [shared("exp-a"), shared("exp-gone"), relay("key-n")], { "exp-a": exp }).execute();
  assert.deepEqual(data.items, [
    {
      id: "exp-a",
      kind: "experiment",
      title: "Run 1",
      status: "done",
      ownerId: "owner",
      canComment: false,
      relayKey: "exp-a",
      experiment: exp,
    },
    { id: "key-n", kind: "vault_page", title: "", status: "", ownerId: "owner", canComment: false, relayKey: "key-n", relayAccess: "edit" },
  ]);
});

test("a received paper summary lists as a paper under its key, opened over the relay like a note", async () => {
  const paper: Share = { ...relay("pap-p"), resourceType: "paper", access: "comment" };
  const data = await useCase([], () => [], [paper]).execute();
  assert.deepEqual(data.items, [
    { id: "pap-p", kind: "paper", title: "", status: "", ownerId: "owner", canComment: false, relayKey: "pap-p", relayAccess: "comment" },
  ]);
});
