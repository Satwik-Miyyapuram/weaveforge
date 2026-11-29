/**
 * Relay notes on /shared: a received note lists read-only with the generic title,
 * its share key is carried for the viewer, and it never reaches the org readers
 * (its key is not a row id). An org share of the same type still reads normally.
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

function useCase(shares: Share[], read: (kind: ShareableType, ids: string[]) => SharedItem[]) {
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
  });
}

test("a received relay note lists read-only under its share key, with the generic title", async () => {
  const seen: { kind: ShareableType; ids: string[] }[] = [];
  const data = await useCase([relay("key-a")], (kind, ids) => {
    seen.push({ kind, ids });
    return [];
  }).execute();
  assert.deepEqual(data.items, [
    {
      id: "key-a",
      kind: "vault_page",
      title: "Shared note",
      status: "",
      ownerId: "owner",
      canComment: false,
      relayKey: "key-a",
    },
  ]);
  // The relay note never reaches the org vault-page reader.
  assert.ok(seen.every((call) => call.ids.length === 0), JSON.stringify(seen));
});

test("org vault pages still read through the org reader next to a relay note", async () => {
  const data = await useCase([relay("key-a"), orgPage("n1")], (kind, ids) =>
    kind === "vault_page"
      ? ids.map((id) => ({ id, kind, title: `t-${id}`, status: "", ownerId: "owner" }))
      : [],
  ).execute();
  const keys = data.items.map((i) => `${i.relayKey ?? "org"}:${i.id}`).sort();
  assert.deepEqual(keys, ["key-a:key-a", "org:n1"]);
});
