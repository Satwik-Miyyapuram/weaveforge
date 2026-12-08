/**
 * 0.9.8 sharing: notes share over the relay, everything else keeps the org-server
 * repository. A fake relay client records calls; the note keys live in a map.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { IShareRepository, NewShareInput, Share } from "@weaveforge/core";

import { RelayShareRepository } from "../infrastructure/relay-share-repository";
import {
  RelayHttpError,
  RelaySignedOutError,
  RelayUnreachableError,
  type RelayGrant,
} from "../infrastructure/relay-share-client";

function fakes(received: RelayGrant[] | Error = [], org: Share[] = [], opts: { papers?: boolean; experiments?: boolean } = {}) {
  const calls: string[] = [];
  const receivedCalls: string[] = [];
  const grants: RelayGrant[] = [];
  const keys = new Map<string, string>();
  const seeds: string[] = [];
  const feeds = new Map<string, unknown>();
  let feedError: Error | null = null;
  const client = {
    async putFeed(key: string, state: unknown) {
      calls.push(`feed ${key} ${JSON.stringify(state)}`);
      feeds.set(key, state);
    },
    async readFeed(key: string) {
      if (feedError) throw feedError;
      if (!feeds.has(key)) throw new RelayHttpError(404, "No such document.");
      return { state: feeds.get(key), epoch: 1 };
    },
    async listReceived() {
      receivedCalls.push("listReceived");
      if (received instanceof Error) throw received;
      return received;
    },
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
    async createLink(input: { key: string; permission: "view" | "comment" | "edit"; expiresAt?: string | null }) {
      const g: RelayGrant = { id: `g${grants.length + 1}`, target_id: input.key, grantee_user: null, permission: input.permission, expires_at: input.expiresAt ?? null };
      grants.push(g);
      calls.push(`link ${input.key} ${input.permission} ${input.expiresAt}`);
      return { grant: g, token: `wl_${g.id}` };
    },
    async redeemLink(token: string) {
      calls.push(`redeem ${token}`);
      const g = grants.find((x) => `wl_${x.id}` === token);
      if (!g) throw new RelayHttpError(404, "This link is not valid any more.");
      return { grant: null, scope: "item", target_id: g.target_id, permission: g.permission };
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
      return org;
    },
  };
  const paperKeys = new Map<string, string>();
  let oldBuild = false;
  const playOldBuild = (on: boolean) => {
    oldBuild = on;
  };
  const papers = {
    keys: {
      async find(id: string) {
        return paperKeys.get(id) ?? null;
      },
      async ensure(id: string) {
        // Like the real map: a key from before the paper prefix is replaced (unless the test plays an old build).
        if (!paperKeys.get(id)?.startsWith(oldBuild ? "" : "pkey-")) paperKeys.set(id, `pkey-${id}`);
        return paperKeys.get(id)!;
      },
      async clear(id: string) {
        paperKeys.delete(id);
      },
    },
    seed: async (paperId: string, key: string) => {
      seeds.push(`paper ${paperId}@${key}`);
      return new Uint8Array([9]);
    },
  };
  const expKeys = new Map<string, string>();
  const experiments = {
    keys: {
      async find(id: string) {
        return expKeys.get(id) ?? null;
      },
      async ensure(id: string) {
        if (!expKeys.has(id)) expKeys.set(id, `exp-${id}`);
        return expKeys.get(id)!;
      },
      async clear(id: string) {
        expKeys.delete(id);
      },
    },
    snapshot: async (id: string) => ({ id, name: `Run ${id}` }),
  };
  const repo = new RelayShareRepository({
    papers: opts.papers ? papers : undefined,
    experiments: opts.experiments ? experiments : undefined,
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
    seed: async (noteId: string, key: string) => {
      seeds.push(`${noteId}@${key}`);
      return new Uint8Array([1, 2, 3]);
    },
    fallback,
  });
  const failFeeds = (error: Error) => {
    feedError = error;
  };
  return { repo, calls, grants, keys, paperKeys, playOldBuild, expKeys, feeds, failFeeds, seeds, fallbackCalls, receivedCalls };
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

test("changing a member's access replaces their grant: one row per person, the new one in before the old goes", async () => {
  const { repo, calls } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1", access: "edit" });
  await repo.grant({ recipientId: "u-3", resourceType: "vault_page", resourceId: "n1", access: "view" });
  calls.length = 0;
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1", access: "comment" });
  assert.deepEqual(calls, ["share key-n1 note 3", "grant key-n1 u-2 comment", "revoke g1"]);
  const rows = await repo.listForResource("vault_page", "n1");
  assert.deepEqual(rows.map((r) => `${r.recipientId} ${r.access}`).sort(), ["u-2 comment", "u-3 view"]);
});

test("sharing an experiment again with the same member leaves one grant", async () => {
  const { repo, calls } = fakes([], [], { experiments: true });
  await repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: "e1", access: "view" });
  await repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: "e1", access: "view" });
  assert.equal(calls.filter((c) => c.startsWith("revoke")).length, 1);
  assert.equal((await repo.listForResource("experiment", "e1")).length, 1);
});

test("the shared copy is seeded under the note's share key, so the merge base is kept per key", async () => {
  const { repo, seeds } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "Thesis/Idea.md", access: "edit" });
  assert.deepEqual(seeds, ["Thesis/Idea.md@key-Thesis/Idea.md"]);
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
  assert.equal(calls.at(-1), "revoke g1");
});

// Revoking the last grant keeps the relay copy and the key, so guest edits the
// owner has not opened yet survive. The owner pulls them on next open.
test("revoking the last grant keeps the relay copy and the key, so unopened guest edits survive", async () => {
  const { repo, calls, keys } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1" });
  await repo.grant({ recipientId: "u-3", resourceType: "vault_page", resourceId: "n1" });
  const [a, b] = await repo.listForResource("vault_page", "n1");
  calls.length = 0;
  await repo.revoke(a!.id);
  assert.deepEqual(calls, ["revoke g1"]);
  await repo.revoke(b!.id);
  assert.deepEqual(calls, ["revoke g1", "revoke g2"]);
  assert.equal(keys.get("n1"), "key-n1");
});

test("someone with two grants (shared by name, then opened a link) lists once, and Remove takes both", async () => {
  const { repo, calls, grants } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1", access: "edit" });
  grants.push({ id: "g9", target_id: "key-n1", grantee_user: "u-2", permission: "view", expires_at: "2099-01-01T00:00:00Z" });
  const listed = await repo.listForResource("vault_page", "n1");
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.access, "edit");
  calls.length = 0;
  await repo.revoke(listed[0]!.id);
  assert.deepEqual(calls.sort(), ["revoke g1", "revoke g9"]);
  assert.deepEqual(await repo.listForResource("vault_page", "n1"), []);
});

test("a grantee the directory may not list carries their name from the relay", async () => {
  const { repo, grants } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "n1" });
  grants.push(
    { id: "g8", target_id: "key-n1", grantee_user: "u-3", permission: "view", expires_at: null, grantee_name: "Outside Person" },
    { id: "g9", target_id: "key-n1", grantee_user: "u-4", permission: "view", expires_at: null, grantee_name: "  " },
  );
  const listed = await repo.listForResource("vault_page", "n1");
  assert.equal(listed.find((s) => s.recipientId === "u-3")!.recipientName, "Outside Person");
  assert.equal("recipientName" in listed.find((s) => s.recipientId === "u-4")!, false);
});

test("a note id with colons still round-trips through the share id", async () => {
  const { repo, calls } = fakes();
  await repo.grant({ recipientId: "u-2", resourceType: "vault_page", resourceId: "a:b" });
  const [s] = await repo.listForResource("vault_page", "a:b");
  await repo.revoke(s!.id);
  assert.deepEqual(calls.slice(-1), ["revoke g1"]);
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

function received(over: Partial<RelayGrant> & { id: string; target_id: string }): RelayGrant {
  return { owner: "owner-1", scope: "item", grantee_user: "me", permission: "view", expires_at: null, ...over };
}

test("org callers never see relay share-key ids: listSharedWithMe returns only org rows, without a relay call", async () => {
  const orgShare: Share = { id: "pg9", ownerId: "o", recipientId: "me", resourceType: "vault_page", resourceId: "org-note", access: "view", createdAt: "t" };
  const { repo, receivedCalls } = fakes([received({ id: "r1", target_id: "key-a" })], [orgShare]);
  assert.deepEqual(await repo.listSharedWithMe("vault_page"), [orgShare]);
  assert.deepEqual(await repo.listSharedWithMe(), [orgShare]);
  assert.deepEqual(await repo.listSharedWithMe("paper"), [orgShare]);
  assert.deepEqual(receivedCalls, []);
});

test("received relay notes list one row per note, as relay:<grant id>, with the sharer as owner", async () => {
  const { repo } = fakes([
    received({ id: "r1", target_id: "key-a", permission: "edit" }),
    received({ id: "r2", target_id: "key-b", owner: "owner-2" }),
  ]);
  const shares = await repo.listReceivedRelayNotes();
  assert.ok(Array.isArray(shares));
  assert.deepEqual(shares.map((s) => s.id), ["relay:r1", "relay:r2"]);
  assert.deepEqual(shares[0], {
    id: "relay:r1",
    ownerId: "owner-1",
    recipientId: "me",
    resourceType: "vault_page",
    resourceId: "key-a",
    access: "edit",
    createdAt: "",
  });
  assert.equal(shares[1]!.ownerId, "owner-2");
});

test("a received note carries the sharer's name from the relay, when it has one", async () => {
  const { repo } = fakes([
    received({ id: "r1", target_id: "key-a", owner_name: "Prof Owner" }),
    received({ id: "r2", target_id: "key-b", owner: "owner-2", owner_name: null }),
    received({ id: "r3", target_id: "key-c", owner: "owner-3", owner_name: "  " }),
  ]);
  const shares = await repo.listReceivedRelayNotes();
  assert.ok(Array.isArray(shares));
  assert.equal(shares[0]!.ownerName, "Prof Owner");
  assert.equal("ownerName" in shares[1]!, false);
  assert.equal("ownerName" in shares[2]!, false);
});

test("a note received twice (two grants) lists once", async () => {
  const { repo } = fakes([
    received({ id: "r1", target_id: "key-a" }),
    received({ id: "r2", target_id: "key-a" }),
  ]);
  const shares = await repo.listReceivedRelayNotes();
  assert.ok(Array.isArray(shares));
  assert.deepEqual(shares.map((s) => s.id), ["relay:r1"]);
});

test("project-scope grants are not listed on /shared", async () => {
  const { repo } = fakes([
    received({ id: "r1", target_id: "proj-1", scope: "project" }),
    received({ id: "r2", target_id: "key-a" }),
  ]);
  const shares = await repo.listReceivedRelayNotes();
  assert.ok(Array.isArray(shares));
  assert.deepEqual(shares.map((s) => s.id), ["relay:r2"]);
});

test("an undeployed relay (404) reads as no answer (null), not as an empty answer", async () => {
  const { repo } = fakes(new RelayHttpError(404, "Not found."));
  assert.equal(await repo.listReceivedRelayNotes(), null);
});

test("an unreachable relay reads as \"unreachable\", so the screen can say so", async () => {
  const { repo } = fakes(new RelayUnreachableError(new TypeError("fetch failed")));
  assert.equal(await repo.listReceivedRelayNotes(), "unreachable");
});

test("a signed-out caller reads as no answer (null), as before", async () => {
  const { repo } = fakes(new RelaySignedOutError());
  assert.equal(await repo.listReceivedRelayNotes(), null);
});

test("a relay that answers with no grants is an empty answer, not no answer", async () => {
  const { repo } = fakes([]);
  assert.deepEqual(await repo.listReceivedRelayNotes(), []);
});

test("a 401 or 500 from the relay is an error, not an empty list", async () => {
  for (const status of [401, 500]) {
    const { repo } = fakes(new RelayHttpError(status, `failed (${status})`));
    await assert.rejects(repo.listReceivedRelayNotes(), (error) => error instanceof RelayHttpError && error.status === status);
  }
});

// 0.9.12: in files mode a paper's summary is shared like a note, as a copy on the relay.
test("with papers on the relay, sharing a paper seeds its summary under the paper's own key", async () => {
  const { repo, calls, paperKeys, seeds, fallbackCalls } = fakes([], [], { papers: true });
  const share = await repo.grant({ recipientId: "u-2", resourceType: "paper", resourceId: "p1", access: "comment" });
  assert.equal(paperKeys.get("p1"), "pkey-p1");
  assert.deepEqual(seeds, ["paper p1@pkey-p1"]);
  assert.deepEqual(calls, ["share pkey-p1 note 1", "grant pkey-p1 u-2 comment"]);
  assert.deepEqual(fallbackCalls, []);
  assert.equal(share.resourceType, "paper");
  assert.equal(share.resourceId, "p1");
});

test("a paper's grants list from the relay and revoke there; an unshared paper lists none", async () => {
  const { repo, calls, fallbackCalls } = fakes([], [], { papers: true });
  assert.deepEqual(await repo.listForResource("paper", "p1"), []);
  await repo.grant({ recipientId: "u-2", resourceType: "paper", resourceId: "p1" });
  const [s] = await repo.listForResource("paper", "p1");
  assert.equal(s!.resourceType, "paper");
  assert.equal(s!.id, "relay:g1:p1");
  await repo.revoke(s!.id);
  assert.equal(calls.at(-1), "revoke g1");
  assert.deepEqual(fallbackCalls, []);
});

test("sharing a paper whose key predates the prefix moves its people to the new key, so they see a paper", async () => {
  const { repo, calls, paperKeys, playOldBuild } = fakes([], [], { papers: true });
  paperKeys.set("p1", "old-p1");
  playOldBuild(true);
  await repo.grant({ recipientId: "u-2", resourceType: "paper", resourceId: "p1", access: "comment" });
  await repo.createLink("paper", "p1", null);
  playOldBuild(false);
  calls.length = 0;
  await repo.grant({ recipientId: "u-3", resourceType: "paper", resourceId: "p1" });
  assert.equal(paperKeys.get("p1"), "pkey-p1");
  assert.deepEqual(calls, [
    "share pkey-p1 note 1",
    "grant pkey-p1 u-2 comment",
    "revoke g1",
    "revoke g2",
    "grant pkey-p1 u-3 view",
  ]);
  const people = await repo.listForResource("paper", "p1");
  assert.deepEqual(people.map((s) => [s.recipientId, s.access]), [["u-2", "comment"], ["u-3", "view"]]);
});

test("re-keying an old paper moves its people to the prefixed key without a new share, so they see a paper", async () => {
  const { repo, calls, paperKeys, playOldBuild } = fakes([], [], { papers: true });
  paperKeys.set("p1", "old-p1");
  playOldBuild(true);
  await repo.grant({ recipientId: "u-2", resourceType: "paper", resourceId: "p1", access: "comment" });
  playOldBuild(false);
  calls.length = 0;
  await repo.rekeyPaper("p1");
  assert.equal(paperKeys.get("p1"), "pkey-p1");
  assert.deepEqual(calls, ["share pkey-p1 note 1", "grant pkey-p1 u-2 comment", "revoke g1"]);
  const people = await repo.listForResource("paper", "p1");
  assert.deepEqual(people.map((s) => [s.recipientId, s.access]), [["u-2", "comment"]]);
});

test("without papers on the relay, re-keying a paper makes no call", async () => {
  const { repo, calls } = fakes();
  await repo.rekeyPaper("p1");
  assert.deepEqual(calls, []);
});

test("a paper and a note with the same id keep separate keys", async () => {
  const { repo, keys, paperKeys } = fakes([], [], { papers: true });
  await repo.grant({ recipientId: "u-2", resourceType: "paper", resourceId: "x" });
  assert.equal(keys.has("x"), false);
  assert.equal(paperKeys.get("x"), "pkey-x");
});

test("with papers on the relay, the blanket paper grant still goes to the org server", async () => {
  const { repo, calls, fallbackCalls } = fakes([], [], { papers: true });
  await repo.grant({ recipientId: "u", resourceType: "paper", resourceId: null });
  await repo.listForResource("paper", null);
  assert.deepEqual(calls, []);
  assert.deepEqual(fallbackCalls, ["grant paper", "list paper"]);
});

test("a view link shares the note's copy, then lists apart from the people (0.9.12)", async () => {
  const { repo, calls, seeds } = fakes();
  assert.equal(repo.takesLinks("vault_page", "n1"), true);
  assert.equal(repo.takesLinks("paper", "p1"), false, "papers stay on the org server without the papers side");
  const { urlToken } = await repo.createLink("vault_page", "n1", "2027-01-01T00:00:00Z");
  assert.equal(urlToken, "wl_g1");
  assert.deepEqual(calls, ["share key-n1 note 3", "link key-n1 view 2027-01-01T00:00:00Z"]);
  assert.deepEqual(seeds, ["n1@key-n1"]);
  await repo.grant({ resourceType: "vault_page", resourceId: "n1", recipientId: "u2", access: "edit" });

  const links = await repo.listLinks("vault_page", "n1");
  assert.deepEqual(links, [
    { id: "relay:g1:n1", ownerId: "", resourceType: "vault_page", resourceId: "n1", access: "view", expiresAt: "2027-01-01T00:00:00Z", createdAt: "" },
  ]);
  const people = await repo.listForResource("vault_page", "n1");
  assert.deepEqual(people.map((s) => s.recipientId), ["u2"], "the link grant is not a person");

  await repo.revoke(links[0]!.id);
  assert.deepEqual(await repo.listLinks("vault_page", "n1"), []);
  assert.equal((await repo.listForResource("vault_page", "n1")).length, 1, "revoking the link keeps the people");
});

test("a paper summary takes links under the paper's key", async () => {
  const { repo, calls } = fakes([], [], { papers: true });
  assert.equal(repo.takesLinks("paper", "p1"), true);
  await repo.createLink("paper", "p1", null);
  assert.deepEqual(calls, ["share pkey-p1 note 1", "link pkey-p1 view null"]);
  assert.equal((await repo.listLinks("paper", "p1")).length, 1);
});

test("no links before the item has a key, and none for org-kept types", async () => {
  const { repo, calls } = fakes();
  assert.deepEqual(await repo.listLinks("vault_page", "n9"), []);
  assert.deepEqual(await repo.listLinks("experiment", "e1"), []);
  await assert.rejects(repo.createLink("experiment", "e1", null), /not shared through the relay/);
  assert.deepEqual(calls, []);
});

test("redeeming opens the shared copy's address; a dead link throws the relay's text", async () => {
  const { repo } = fakes();
  const { urlToken } = await repo.createLink("vault_page", "n1", null);
  assert.deepEqual(await repo.redeemLink(urlToken), {
    resourceType: "vault_page",
    resourceId: "key-n1",
    href: "/shared?relay=key-n1",
  });
  await assert.rejects(repo.redeemLink("wl_nope"), /not valid any more/);
});

test("sharing an experiment puts a read-only snapshot feed on the relay, granted view only (0.9.12)", async () => {
  const { repo, calls, expKeys, fallbackCalls } = fakes([], [], { experiments: true });
  const share = await repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: "e1", access: "comment" });
  assert.equal(expKeys.get("e1"), "exp-e1");
  assert.deepEqual(calls, ["share exp-e1 feed 0", 'feed exp-e1 {"id":"e1","name":"Run e1"}', "grant exp-e1 u-2 view"]);
  assert.equal(share.access, "view");
  assert.equal(share.resourceType, "experiment");
  assert.deepEqual(fallbackCalls, []);
});

test("an experiment's grants list and revoke on the relay; links stay off for it", async () => {
  const { repo, calls } = fakes([], [], { experiments: true });
  assert.deepEqual(await repo.listForResource("experiment", "e1"), []);
  await repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: "e1" });
  const listed = await repo.listForResource("experiment", "e1");
  assert.deepEqual(listed.map((s) => s.id), ["relay:g1:e1"]);
  await repo.revoke(listed[0]!.id);
  assert.equal(calls.at(-1), "revoke g1");
  assert.equal(repo.takesLinks("experiment", "e1"), false);
});

test("without experiments on the relay, and for the blanket grant, experiments stay on the org server", async () => {
  const off = fakes();
  await off.repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: "e1" });
  assert.deepEqual(off.fallbackCalls, ["grant experiment"]);
  const on = fakes([], [], { experiments: true });
  await on.repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: null });
  assert.deepEqual(on.fallbackCalls, ["grant experiment"]);
  assert.deepEqual(on.calls, []);
});

test("saving a shared experiment republishes its snapshot; an unshared one makes no call", async () => {
  const { repo, calls } = fakes([], [], { experiments: true });
  await repo.republishExperiment("e1");
  assert.deepEqual(calls, []);
  await repo.grant({ recipientId: "u-2", resourceType: "experiment", resourceId: "e1" });
  calls.length = 0;
  await repo.republishExperiment("e1");
  assert.deepEqual(calls, ['feed exp-e1 {"id":"e1","name":"Run e1"}']);
});

test("received experiment feeds list as experiments; supervision feeds are not listed", async () => {
  const { repo } = fakes([
    received({ id: "r1", target_id: "exp-e1", permission: "view" }),
    received({ id: "r2", target_id: "sup-u9", permission: "view" }),
    received({ id: "r3", target_id: "key-a" }),
  ]);
  const shares = await repo.listReceivedRelayNotes();
  assert.ok(Array.isArray(shares));
  assert.deepEqual(shares.map((s) => [s.id, s.resourceType, s.resourceId]), [
    ["relay:r1", "experiment", "exp-e1"],
    ["relay:r3", "vault_page", "key-a"],
  ]);
});

test("a received experiment reads from its feed; no access, no feed or no relay read as null", async () => {
  const { repo, feeds, failFeeds } = fakes();
  feeds.set("exp-e1", { id: "e1", name: "Run e1" });
  assert.deepEqual(await repo.readSharedExperiment("exp-e1"), { id: "e1", name: "Run e1" });
  assert.equal(await repo.readSharedExperiment("exp-missing"), null);
  failFeeds(new RelayHttpError(403, "No access to this document."));
  assert.equal(await repo.readSharedExperiment("exp-e1"), null);
  failFeeds(new RelayUnreachableError(new TypeError("fetch failed")));
  assert.equal(await repo.readSharedExperiment("exp-e1"), null);
  failFeeds(new RelayHttpError(500, "boom"));
  await assert.rejects(repo.readSharedExperiment("exp-e1"));
});

test("received paper summaries list as papers, so /shared does not call them notes", async () => {
  const { repo } = fakes([
    received({ id: "r1", target_id: "pap-p1", permission: "comment" }),
    received({ id: "r2", target_id: "key-a" }),
  ]);
  const shares = await repo.listReceivedRelayNotes();
  assert.ok(Array.isArray(shares));
  assert.deepEqual(shares.map((s) => [s.id, s.resourceType, s.resourceId, s.access]), [
    ["relay:r1", "paper", "pap-p1", "comment"],
    ["relay:r2", "vault_page", "key-a", "view"],
  ]);
});
