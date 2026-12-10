import assert from "node:assert/strict";
import { test } from "node:test";

import { SharingFacade } from "../sharing";

const withoutLinks = () =>
  new SharingFacade({
    createShareLink: null,
    redeemShareLink: null,
    manageShareLinks: null,
    revokeShareLink: null,
    session: { requireUserId: async () => "u1" },
  } as never);

test("share-link calls without the PostgREST backend fail with one clear message (10-32)", async () => {
  const f = withoutLinks();
  assert.equal(f.shareLinksEnabled(), false);
  const msg = /Share links require the PostgREST backend\./;
  await assert.rejects(f.createShareLink({ resourceType: "paper", resourceId: "p" }), msg);
  await assert.rejects(f.redeemShareLink("tok"), msg);
  await assert.rejects(f.revokeShareLink({ id: "l" }), msg);
  assert.deepEqual(await f.listShareLinks("paper", "p"), []);
});

test("share-link calls reach the use case when it is wired (10-32)", async () => {
  const calls: string[] = [];
  const f = new SharingFacade({
    createShareLink: { execute: async (i: unknown) => (calls.push(`create ${JSON.stringify(i)}`), "c") },
    redeemShareLink: { execute: async (t: string) => (calls.push(`redeem ${t}`), "r") },
    manageShareLinks: null,
    revokeShareLink: { execute: async (i: unknown) => (calls.push(`revoke ${JSON.stringify(i)}`), "v") },
    session: { requireUserId: async () => "u1" },
  } as never);
  assert.equal(await f.createShareLink({ resourceType: "paper", resourceId: "p" }), "c");
  assert.equal(await f.redeemShareLink("tok"), "r");
  assert.equal(await f.revokeShareLink({ id: "l" }), "v");
  assert.deepEqual(calls, [
    'create {"ownerId":"u1","resourceType":"paper","resourceId":"p"}',
    "redeem tok",
    'revoke {"ownerId":"u1","linkId":"l"}',
  ]);
});

test("relay items get relay links; others keep the org path (0.9.12)", async () => {
  const calls: string[] = [];
  const relayLinks = {
    takesLinks: (type: string) => type === "vault_page",
    createLink: async (type: string, id: string, expiresAt: string | null) => (calls.push(`relay create ${type} ${id} ${expiresAt}`), { urlToken: "wl_t" }),
    listLinks: async (type: string, id: string) => (calls.push(`relay list ${type} ${id}`), []),
    redeemLink: async (t: string) => (calls.push(`relay redeem ${t}`), { resourceType: "vault_page", resourceId: "k", href: "/shared?relay=k" }),
    revoke: async (id: string) => void calls.push(`relay revoke ${id}`),
  };
  const f = new SharingFacade({
    createShareLink: null,
    redeemShareLink: { execute: async (t: string) => (calls.push(`org redeem ${t}`), "r") },
    manageShareLinks: null,
    revokeShareLink: null,
    relayLinks,
    session: { requireUserId: async () => "u1" },
  } as never);
  assert.equal(f.shareLinksEnabled("vault_page", "n1"), true);
  assert.equal(f.shareLinksEnabled("experiment", "e1"), false);
  assert.equal(f.shareLinksEnabled(), false);

  assert.deepEqual(await f.createShareLink({ resourceType: "vault_page", resourceId: "n1", expiresAt: null }), { urlToken: "wl_t" });
  await f.listShareLinks("vault_page", "n1");
  assert.equal((await f.redeemShareLink("wl_abc")).href, "/shared?relay=k");
  assert.equal(await f.redeemShareLink("orgtoken"), "r");
  await f.revokeShareLink({ id: "relay:g1:n1" });
  await assert.rejects(f.createShareLink({ resourceType: "experiment", resourceId: "e1" }), /PostgREST backend/);
  assert.deepEqual(calls, [
    "relay create vault_page n1 null",
    "relay list vault_page n1",
    "relay redeem wl_abc",
    "org redeem orgtoken",
    "relay revoke relay:g1:n1",
  ]);
});
