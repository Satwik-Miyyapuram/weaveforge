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

import { RelayYjsProvider, type RelayEvent, type RelaySocket } from "../infrastructure/relay-yjs-provider";

const tick = () => new Promise((r) => setTimeout(r, 0));

class FakeSocket implements RelaySocket {
  binaryType = "blob";
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(
    readonly url: string,
    readonly protocols: string[],
    private readonly hub: FakeHub,
  ) {}
  send(data: string | Uint8Array) {
    if (this.closed) throw new Error("send on closed socket");
    this.hub.receive(this, data);
  }
  close() {
    this.closed = true;
    this.hub.leave(this);
  }
  deliver(data: string | Uint8Array) {
    if (this.closed) return;
    this.onmessage?.({ data: typeof data === "string" ? data : data.slice().buffer });
  }
  drop() {
    this.closed = true;
    this.hub.leave(this);
    this.onclose?.();
  }
}

class FakeHub {
  readonly doc = new Y.Doc();
  readonly sockets: FakeSocket[] = [];
  readonly opened: FakeSocket[] = [];
  readOnlyTokens = new Set<string>();
  epoch = 1;

  open = (url: string, protocols: string[]): RelaySocket => {
    const socket = new FakeSocket(url, protocols, this);
    this.opened.push(socket);
    queueMicrotask(() => {
      this.sockets.push(socket);
      socket.readyState = 1;
      socket.onopen?.();
      const ro = this.readOnlyTokens.has(protocols[1]!);
      socket.deliver(JSON.stringify({ type: "hello", epoch: this.epoch, format_version: 1, permission: ro ? "view" : "edit", read_only: ro }));
    });
    return socket;
  };

  leave(socket: FakeSocket) {
    const at = this.sockets.indexOf(socket);
    if (at >= 0) this.sockets.splice(at, 1);
  }

  receive(from: FakeSocket, data: string | Uint8Array) {
    if (typeof data === "string") return;
    const decoder = decoding.createDecoder(data);
    if (decoding.readVarUint(decoder) !== 0) return;
    const kind = decoding.readVarUint(decoder);
    const payload = decoding.readVarUint8Array(decoder);
    if (kind === syncProtocol.messageYjsSyncStep1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeSyncStep2(encoder, this.doc, payload);
      from.deliver(encoding.toUint8Array(encoder));
      return;
    }
    if (this.readOnlyTokens.has(from.protocols[1]!)) {
      from.deliver(JSON.stringify({ type: "denied", reason: "read-only" }));
      return;
    }
    Y.applyUpdate(this.doc, payload);
    for (const other of this.sockets) if (other !== from) other.deliver(data);
  }
}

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
