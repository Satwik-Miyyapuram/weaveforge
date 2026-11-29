/**
 * 0.9.8 sharing: notes share over the relay, everything else keeps the org-server
 * repository. A fake relay client records calls; the note keys live in a map.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { IShareRepository, NewShareInput, Share } from "@weaveforge/core";

import { RelayShareRepository } from "../infrastructure/relay-share-repository";
import type { RelayGrant } from "../infrastructure/relay-share-client";

function fakes() {
  const calls: string[] = [];
  const grants: RelayGrant[] = [];
  const keys = new Map<string, string>();
  const client = {
    async share(input: { key: string; kind: string; state: Uint8Array }) {
      calls.push(`share ${input.key} ${input.kind} ${input.state.length}`);
    },
    async grant(input: { key: string; user: string; permission: "view" | "comment" | "edit" }) {
      const g: RelayGrant = { id: `g${grants.length + 1}`, target_id: input.key, grantee_user: input.user, permission: input.permission, expires_at: null };
      grants.push(g);
      calls.push(`grant ${input.key} ${input.user} ${input.permission}`);
      return g;
    },
    async listGrants(key?: string) {
      return grants.filter((g) => g.target_id === key);
    },
    async revoke(id: string) {
      calls.push(`revoke ${id}`);
      grants.splice(grants.findIndex((g) => g.id === id), 1);
    },
    async unshare(key: string) {
      calls.push(`unshare ${key}`);
      return "deleted" as const;
    },
  };
  const fallbackCalls: string[] = [];
  const fallback: IShareRepository = {
    async grant(input: NewShareInput): Promise<Share> {
      fallbackCalls.push(`grant ${input.resourceType}`);
      return { id: "pg1", ownerId: "o", recipientId: input.recipientId, resourceType: input.resourceType, resourceId: input.resourceId, access: input.access ?? "view", createdAt: "t" };
    },
    async revoke(id) {
      fallbackCalls.push(`revoke ${id}`);
    },
    async listForResource(type) {
      fallbackCalls.push(`list ${type}`);
      return [];
    },
    async listSharedWithMe() {
      fallbackCalls.push("withMe");
      return [];
    },
  };
  const repo = new RelayShareRepository({
    client,
    keys: {
      async find(id) {
        return keys.get(id) ?? null;
      },
      async ensure(id) {
        if (!keys.has(id)) keys.set(id, `key-${id}`);
        return keys.get(id)!;
      },
      async clear(id) {
        calls.push(`clear ${id}`);
        keys.delete(id);
      },
    },
    seed: async () => new Uint8Array([1, 2, 3]),
    fallback,
  });
  return { repo, calls, keys, fallbackCalls };
}

test("sharing a note puts it on the relay under its share key, then grants the member", async () => {
  const { repo, calls, keys } = fakes();
  const share = await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1", access: "edit" });
  assert.equal(keys.get("n1"), "key-n1");
  assert.deepEqual(calls, ["share key-n1 note 3", "grant key-n1 u-2 edit"]);
  assert.equal(share.recipientId, "u-2");
  assert.equal(share.access, "edit");
  assert.equal(share.resourceId, "n1");
});

test("a note's grants are listed from the relay; an unshared note lists none without a call", async () => {
  const { repo, calls } = fakes();
  assert.deepEqual(await repo.listForResource("vault_page", "n1"), []);
  assert.deepEqual(calls, []);
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1" });
  const listed = await repo.listForResource("vault_page", "n1");
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.access, "view");
  await repo.revoke(listed[0]!.id);
  assert.equal(listed[0]!.id, "relay:g1:n1");
  assert.equal(calls.at(-3), "revoke g1");
});

// Removing the last person stops the share: the relay copy goes and the note
// loses its key, so it opens from the file only and never leaves the folder.
test("revoking the last grant unshares the note; an earlier one only removes that person", async () => {
  const { repo, calls, keys } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1" });
  await repo.grant({ recipientId: "u-3", resourceType: "vault_page", resourceId: "n1" });
  const [a, b] = await repo.listForResource("vault_page", "n1");
  calls.length = 0;
  await repo.revoke(a!.id);
  assert.deepEqual(calls, ["revoke g1"]);
  assert.equal(keys.get("n1"), "key-n1");
  await repo.revoke(b!.id);
  assert.deepEqual(calls, ["revoke g1", "revoke g2", "unshare key-n1", "clear n1"]);
  assert.equal(keys.has("n1"), false);
});

test("a note id with colons still round-trips through the share id", async () => {
  const { repo, calls } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "a:b" });
  const [s] = await repo.listForResource("vault_page", "a:b");
  await repo.revoke(s!.id);
  assert.deepEqual(calls.slice(-3), ["revoke g1", "unshare key-a:b", "clear a:b"]);
});

test("other types and the blanket note grant stay on the org-server repository", async () => {
  const { repo, calls, fallbackCalls } = fakes();
  await repo.grant({ recipientId: "u", resourceType: "paper", resourceId: "p1" });
  await repo.grant({ recipientId: "u", resourceType: "vault_page", resourceId: null });
  await repo.listForResource("milestone", "m1");
  await repo.revoke("pg1");
  await repo.listSharedWithMe();
  assert.deepEqual(calls, []);
  assert.deepEqual(fallbackCalls, ["grant paper", "grant vault_page", "list milestone", "revoke pg1", "withMe"]);
});
