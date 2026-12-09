/**
 * 0.9.8 sharing: the relay HTTP routes (share, unshare, grants) against a fake fetch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  RelayHttpError,
  RelayShareClient,
  RelaySignedOutError,
  RelayUnreachableError,
  isShareKey,
  newShareKey,
} from "../infrastructure/relay-share-client";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function fakeFetch(reply: (call: Call) => { status?: number; body?: unknown }) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const call: Call = {
      url,
      method: String(init.method),
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const { status = 200, body = {} } = reply(call);
    return new Response(body === null ? "" : JSON.stringify(body), { status });
  };
  return { calls, fetch };
}

const KEY = "2f0c6b1e-7d4a-4a51-9b1e-0c7e7d1a2b3c";

function client(reply: Parameters<typeof fakeFetch>[0], token: string | null = "tok") {
  const f = fakeFetch(reply);
  return { ...f, c: new RelayShareClient({ relayOrigin: "https://relay.test/", token: async () => token, fetch: f.fetch }) };
}

test("share posts the Yjs state as base64 with the bearer token", async () => {
  const { calls, c } = client(() => ({ status: 201 }));
  await c.share({ key: KEY, kind: "note", state: new Uint8Array([1, 2, 255]) });
  assert.equal(calls[0]!.url, `https://relay.test/shared-docs/${KEY}`);
  assert.equal(calls[0]!.method, "POST");
  assert.equal(calls[0]!.headers.Authorization, "Bearer tok");
  assert.deepEqual(calls[0]!.body, { kind: "note", format_version: 1, state: "AQL/", project_id: null });
});

test("a 409 from the relay surfaces its error text", async () => {
  const { c } = client(() => ({ status: 409, body: { error: "already shared by someone else" } }));
  await assert.rejects(c.share({ key: KEY, kind: "note", state: new Uint8Array() }), /already shared by someone else/);
});

test("an error with no JSON body still says the status", async () => {
  const { c } = client(() => ({ status: 500, body: null }));
  await assert.rejects(c.unshare(KEY), /\(500\)/);
});

test("unshare reports closing while a device still holds the lease", async () => {
  const closing = client(() => ({ status: 202, body: { status: "closing" } }));
  assert.equal(await closing.c.unshare(KEY), "closing");
  assert.equal(closing.calls[0]!.method, "DELETE");
  assert.equal(closing.calls[0]!.body, undefined);
  const deleted = client(() => ({ status: 200, body: { status: "deleted" } }));
  assert.equal(await deleted.c.unshare(KEY), "deleted");
});

test("grant, list and revoke use the item scope and the share key", async () => {
  const grant = { id: "g1", target_id: KEY, grantee_user: "u2", permission: "edit", expires_at: null };
  const { calls, c } = client((call) =>
    call.method === "GET" ? { body: { grants: [grant] } } : call.method === "POST" ? { status: 201, body: grant } : {},
  );
  assert.deepEqual(await c.grant({ key: KEY, user: "u2", permission: "edit" }), grant);
  assert.deepEqual(calls[0]!.body, { scope: "item", target_id: KEY, grantee_user: "u2", permission: "edit", expires_at: null });
  assert.deepEqual(await c.listGrants(KEY), [grant]);
  assert.equal(calls[1]!.url, `https://relay.test/grants?target_id=${KEY}`);
  assert.deepEqual(await c.listGrants(), [grant]);
  assert.equal(calls[2]!.url, "https://relay.test/grants");
  await c.revoke("g1");
  assert.equal(calls[3]!.url, "https://relay.test/grants/g1");
  assert.equal(calls[3]!.method, "DELETE");
});

test("signed out or a path id never reaches the relay", async () => {
  const out = client(() => ({}), null);
  await assert.rejects(out.c.listGrants(), /Sign in/);
  assert.equal(out.calls.length, 0);
  const bad = client(() => ({}));
  await assert.rejects(bad.c.unshare("Notes/a b.md"), /Not a share key/);
  assert.equal(bad.calls.length, 0);
});

test("share keys are UUIDs the relay accepts; paths are not", () => {
  assert.ok(isShareKey(newShareKey()));
  assert.ok(isShareKey(KEY));
  assert.ok(!isShareKey("Notes/a.md"));
  assert.ok(!isShareKey(""));
  assert.ok(!isShareKey("x".repeat(129)));
  assert.ok(!isShareKey(42));
});

test("listReceived reads the grants that name the caller as recipient", async () => {
  const grant = { id: "g1", owner: "owner-1", scope: "item", target_id: KEY, grantee_user: "me", permission: "view", expires_at: null };
  const { calls, c } = client(() => ({ body: { grants: [grant] } }));
  const received = await c.listReceived();
  assert.equal(calls[0]!.url, "https://relay.test/grants/received");
  assert.equal(calls[0]!.method, "GET");
  assert.equal(calls[0]!.headers.Authorization, "Bearer tok");
  assert.deepEqual(received, [grant]);
});

test("listReceived is empty when the relay returns no grants field", async () => {
  const { c } = client(() => ({ body: {} }));
  assert.deepEqual(await c.listReceived(), []);
});

test("a non-ok reply throws a RelayHttpError carrying the status", async () => {
  for (const status of [401, 500]) {
    const { c } = client(() => ({ status, body: { error: "nope" } }));
    await assert.rejects(c.unshare(KEY), (error) => error instanceof RelayHttpError && error.status === status);
  }
});

test("a network failure throws RelayUnreachableError, not a raw fetch error", async () => {
  const c = new RelayShareClient({
    relayOrigin: "https://relay.test/",
    token: async () => "tok",
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(c.unshare(KEY), (error) => error instanceof RelayUnreachableError);
});

test("no session throws RelaySignedOutError before any request", async () => {
  const { c, calls } = client(() => ({}), null);
  await assert.rejects(c.unshare(KEY), (error) => error instanceof RelaySignedOutError);
  assert.equal(calls.length, 0);
});

test("createLink posts an item link and returns the one-time token", async () => {
  const grant = { id: "g1", target_id: KEY, grantee_user: null, permission: "view", expires_at: "2027-01-01T00:00:00Z" };
  const { calls, c } = client(() => ({ status: 201, body: { grant, token: "wl_abc" } }));
  const made = await c.createLink({ key: KEY, permission: "view", expiresAt: "2027-01-01T00:00:00Z" });
  assert.equal(calls[0]!.url, "https://relay.test/grants/link");
  assert.equal(calls[0]!.method, "POST");
  assert.deepEqual(calls[0]!.body, { scope: "item", target_id: KEY, permission: "view", expires_at: "2027-01-01T00:00:00Z" });
  assert.equal(made.token, "wl_abc");
  assert.equal(made.grant.grantee_user, null);
});

test("createLink refuses a bad key before calling the relay", async () => {
  const { calls, c } = client(() => ({}));
  await assert.rejects(c.createLink({ key: "../x", permission: "view" }), /Not a share key/);
  assert.equal(calls.length, 0);
});

test("redeemLink posts the token; a dead link surfaces the relay's message", async () => {
  const { calls, c } = client((call) =>
    (call.body as { token: string }).token === "wl_dead"
      ? { status: 404, body: { error: "This link is not valid any more." } }
      : { body: { grant: null, scope: "item", target_id: KEY, permission: "view" } },
  );
  const ok = await c.redeemLink("wl_live");
  assert.equal(calls[0]!.url, "https://relay.test/links/redeem");
  assert.deepEqual(calls[0]!.body, { token: "wl_live" });
  assert.equal(ok.target_id, KEY);
  assert.equal(ok.grant, null);
  await assert.rejects(c.redeemLink("wl_dead"), (e: unknown) => e instanceof RelayHttpError && e.status === 404 && /not valid any more/.test(e.message));
});

test("putFeed restores the feed as json; readFeed reads it back (0.9.12)", async () => {
  const { calls, c } = client((call) =>
    call.method === "GET" ? { body: { state: { n: 1 }, epoch: 2 } } : { body: { epoch: 2 } },
  );
  await c.putFeed("sup-u1", { n: 1 });
  assert.equal(calls[0]!.url, "https://relay.test/shared-docs/sup-u1/state");
  assert.equal(calls[0]!.method, "POST");
  assert.deepEqual(calls[0]!.body, { kind: "feed", encoding: "json", state: { n: 1 } });
  assert.deepEqual(await c.readFeed("sup-u1"), { state: { n: 1 }, epoch: 2 });
  assert.equal(calls[1]!.method, "GET");
  assert.equal(calls[1]!.url, "https://relay.test/shared-docs/sup-u1/state");
});

test("feed calls refuse a bad key before calling the relay", async () => {
  const { calls, c } = client(() => ({}));
  await assert.rejects(c.putFeed("../x", {}), /Not a share key/);
  await assert.rejects(c.readFeed("a b"), /Not a share key/);
  assert.equal(calls.length, 0);
});
