/**
 * 0.9.8 sharing: the relay client. A fake hub stands in for `collab/ws.rs`: it
 * greets with `hello`, answers sync step 1 with step 2, applies updates and
 * relays them to the other sockets, and refuses writes from read-only callers.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as syncProtocol from "y-protocols/sync";

import { RelayYjsProvider, type RelayEvent } from "../infrastructure/relay-yjs-provider";
import { YjsCommentRepository } from "../infrastructure/yjs-comment-repository";
import { FakeHub } from "./relay-fake-hub";

const tick = () => new Promise((r) => setTimeout(r, 0));

function client(hub: FakeHub, token = "tok-a", events: RelayEvent[] = []) {
  const doc = new Y.Doc();
  const provider = new RelayYjsProvider({
    doc,
    itemId: "Notes/a b.md",
    relayOrigin: "https://relay.test/",
    token: async () => token,
    openSocket: hub.open,
    onEvent: (e) => events.push(e),
    timing: { rejoinBaseMs: 1, rejoinMaxMs: 4 },
  });
  return { doc, provider, events, text: () => doc.getText("t").toString() };
}

test("connects to the item's socket with the token in the subprotocol, never the URL", async () => {
  const hub = new FakeHub();
  const a = client(hub);
  await tick();
  const socket = hub.opened[0]!;
  assert.equal(socket.url, "wss://relay.test/collab/ws/Notes%2Fa%20b.md");
  assert.deepEqual(socket.protocols, ["wf.v1", "tok-a"]);
  assert.ok(!socket.url.includes("tok-a"));
  assert.equal(a.events[0]?.type, "hello");
  a.provider.destroy();
});

test("a joining client gets the server's text, and edits reach the other client", async () => {
  const hub = new FakeHub();
  hub.doc.getText("t").insert(0, "hello");
  const a = client(hub);
  const b = client(hub, "tok-b");
  await tick();
  assert.equal(a.text(), "hello");
  assert.equal(b.text(), "hello");
  a.doc.getText("t").insert(5, " world");
  assert.equal(b.text(), "hello world");
  assert.equal(hub.doc.getText("t").toString(), "hello world");
  a.provider.destroy();
  b.provider.destroy();
});

test("edits made offline are sent once, merged, after the socket comes back", async () => {
  const hub = new FakeHub();
  const a = client(hub);
  await tick();
  hub.opened[0]!.drop();
  a.doc.getText("t").insert(0, "x");
  a.doc.getText("t").insert(1, "y");
  assert.equal(hub.doc.getText("t").toString(), "");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hub.opened.length, 2, "reconnected");
  assert.equal(hub.doc.getText("t").toString(), "xy");
  a.provider.destroy();
});

test("a read-only caller never sends edits and drops its offline queue", async () => {
  const hub = new FakeHub();
  hub.readOnlyTokens.add("tok-v");
  hub.doc.getText("t").insert(0, "base");
  const v = client(hub, "tok-v");
  await tick();
  assert.equal(v.text(), "base");
  v.doc.getText("t").insert(0, "!");
  assert.equal(hub.doc.getText("t").toString(), "base");
  assert.ok(!v.events.some((e) => e.type === "denied"), "nothing was sent to be denied");
  v.provider.destroy();
});

test("a commenter sends comment writes, never text edits, even ones made offline", async () => {
  const hub = new FakeHub();
  hub.commentTokens.add("tok-c");
  hub.doc.getText("t").insert(0, "base");
  const c = client(hub, "tok-c");
  await tick();
  const repo = new YjsCommentRepository(c.doc, { authorId: "user-c" });
  await repo.add({ resourceType: "relay_note", resourceId: "k", body: "online" });
  hub.opened[0]!.drop();
  await repo.add({ resourceType: "relay_note", resourceId: "k", body: "offline" });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hub.opened.length, 2, "reconnected");
  const onHub = new YjsCommentRepository(hub.doc, { authorId: "hub" });
  assert.deepEqual((await onHub.list("relay_note", "k")).map((x) => x.body), ["online", "offline"]);
  c.doc.getText("t").insert(0, "!");
  assert.equal(hub.doc.getText("t").toString(), "base");
  assert.ok(!c.events.some((e) => e.type === "denied"), "nothing was sent to be denied");
  c.provider.destroy();
});

test("a viewer keeps comment writes to itself", async () => {
  const hub = new FakeHub();
  hub.readOnlyTokens.add("tok-v");
  const v = client(hub, "tok-v");
  await tick();
  await new YjsCommentRepository(v.doc, { authorId: "user-v" }).add({ resourceType: "relay_note", resourceId: "k", body: "x" });
  assert.equal(hub.doc.getArray("comments").length, 0);
  assert.ok(!v.events.some((e) => e.type === "denied"), "nothing was sent to be denied");
  v.provider.destroy();
});

test("an editor's comment writes reach the hub", async () => {
  const hub = new FakeHub();
  const a = client(hub);
  await tick();
  await new YjsCommentRepository(a.doc, { authorId: "user-a" }).add({ resourceType: "relay_note", resourceId: "k", body: "x" });
  assert.equal(hub.doc.getArray("comments").length, 1);
  a.provider.destroy();
});

test("revoked stops for good; rejoin stops and reports the new epoch", async () => {
  const hub = new FakeHub();
  const a = client(hub);
  await tick();
  hub.opened[0]!.deliver(JSON.stringify({ type: "denied", reason: "revoked" }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hub.opened.length, 1, "no reconnect after revoke");
  assert.ok(hub.opened[0]!.closed);

  const b = client(hub, "tok-b");
  await tick();
  hub.opened[1]!.deliver(JSON.stringify({ type: "rejoin", epoch: 7 }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hub.opened.length, 2);
  assert.deepEqual(b.events.at(-1), { type: "rejoin", epoch: 7 });
  a.provider.destroy();
  b.provider.destroy();
});

test("signed out opens no socket; destroy closes it and stops reconnecting", async () => {
  const hub = new FakeHub();
  const events: RelayEvent[] = [];
  const p = new RelayYjsProvider({
    doc: new Y.Doc(), itemId: "x", relayOrigin: "http://localhost:8787", token: async () => null,
    openSocket: hub.open, onEvent: (e) => events.push(e),
  });
  await tick();
  assert.equal(hub.opened.length, 0);
  assert.deepEqual(events, [{ type: "offline" }]);
  p.destroy();

  const a = client(hub);
  await tick();
  a.provider.destroy();
  assert.ok(hub.opened[0]!.closed);
  a.doc.getText("t").insert(0, "late");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hub.opened.length, 1);
  assert.equal(hub.doc.getText("t").toString(), "");
});

test("the second connect after hello carries the epoch", async () => {
  const hub = new FakeHub();
  hub.epoch = 3;
  const a = client(hub);
  await tick();
  hub.opened[0]!.drop();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(hub.opened[1]!.url, /\?epoch=3$/);
  a.provider.destroy();
});

test("onSynced fires once, after the server's state is in the doc", async () => {
  const hub = new FakeHub();
  hub.doc.getText("t").insert(0, "server");
  const doc = new Y.Doc();
  const seen: string[] = [];
  const p = new RelayYjsProvider({
    doc, itemId: "k", relayOrigin: "https://relay.test", token: async () => "tok-a", openSocket: hub.open,
    onSynced: () => seen.push(doc.getText("t").toString()),
    timing: { rejoinBaseMs: 1, rejoinMaxMs: 4 },
  });
  await tick();
  hub.opened[0]!.drop();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, ["server"], "once, with the server's text, not again on reconnect");
  p.destroy();
});

test("malformed binary frames are caught instead of throwing uncaught", async () => {
  const hub = new FakeHub();
  const a = client(hub);
  await tick();
  const socket = hub.opened[0]!;
  // Truncated / invalid sync frame (message kind 0 followed by bogus varuint)
  const garbage = new Uint8Array([0, 0xff, 0xff, 0xff, 0xff, 0xff]).buffer;
  assert.doesNotThrow(() => {
    socket.onmessage?.({ data: garbage });
  });
  a.provider.destroy();
});
