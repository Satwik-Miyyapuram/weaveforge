/**
 * 0.9.8 shared with me: a note received over the relay opens read-only. The viewer
 * is seeded only from the relay, sends nothing but the sync handshake, and shows
 * denied and offline states instead of an empty note.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";

import { firstHeading, guardReadOnly, openRelayNoteView, type NoteViewState } from "../infrastructure/relay-note-view";
import type { RelaySocket } from "../infrastructure/relay-yjs-provider";
import { YjsCommentRepository } from "../infrastructure/yjs-comment-repository";
import { FakeHub, FakeSocket } from "./relay-fake-hub";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Open a viewer on the hub; record every frame the viewer's socket actually sends. */
function viewer(hub: FakeHub, states: NoteViewState[], token: string | null = "tok-v") {
  const sent: (string | Uint8Array)[] = [];
  const stores: (YjsCommentRepository | null)[] = [];
  const close = openRelayNoteView({
    shareKey: "key-a",
    relayOrigin: "https://relay.test",
    token: async () => token,
    openSocket: (url, protocols) => {
      const socket = hub.open(url, protocols) as FakeSocket;
      const real = socket.send.bind(socket);
      socket.send = (data) => {
        sent.push(data);
        real(data);
      };
      return socket;
    },
    onState: (s) => states.push(s),
    onComments: (c) => stores.push(c),
    authorId: "user-v",
    timing: { rejoinBaseMs: 1, rejoinMaxMs: 4 },
  });
  return { close, sent, comments: () => stores[stores.length - 1] };
}

const last = (states: NoteViewState[]) => states[states.length - 1];

test("opens the server's note and shows its text, sending only the sync handshake", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "# Plan\nhello");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states);
  await tick();
  await tick();
  assert.deepEqual(last(states), { status: "live", text: "# Plan\nhello", canEdit: true });
  // Only the step-1 handshake leaves a viewer; no sync step 2 or update frame.
  for (const frame of v.sent) {
    assert.ok(frame instanceof Uint8Array, "handshake is binary");
    assert.equal(frame[0], 0);
    assert.equal(frame[1], 0, "sync step 1 only");
  }
  assert.ok(v.sent.length >= 1);
  v.close();
});

test("the server's later edits reach the view; the server's text is never replaced by an empty body", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "one");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states);
  await tick();
  await tick();
  const update = Y.encodeStateAsUpdate(hub.doc);
  const other = new Y.Doc();
  Y.applyUpdate(other, update);
  other.getText("body").insert(3, " two");
  const frame = encoding.createEncoder();
  encoding.writeVarUint(frame, 0);
  encoding.writeVarUint(frame, 2);
  encoding.writeVarUint8Array(frame, Y.encodeStateAsUpdate(other, Y.encodeStateVector(hub.doc)));
  hub.opened[0]!.deliver(encoding.toUint8Array(frame));
  assert.deepEqual(last(states), { status: "live", text: "one two", canEdit: true });
  v.close();
});

test("a socket that would send a doc update is dropped at send; the handshake still passes", () => {
  const sent: (string | Uint8Array)[] = [];
  const socket = {
    binaryType: "blob",
    readyState: 1,
    onopen: null,
    onmessage: null,
    onclose: null,
    send(data: string | Uint8Array) {
      sent.push(data);
    },
    close() {},
    deliver() {},
  } as unknown as RelaySocket;
  guardReadOnly(socket);
  const step1 = new Uint8Array([0, 0, 0]);
  const step2 = new Uint8Array([0, 1, 0]);
  const update = new Uint8Array([0, 2, 0]);
  socket.send(step1);
  socket.send(step2);
  socket.send(update);
  assert.deepEqual(sent, [step1]);
});

test("the guard drops everything but a binary sync step 1, including ArrayBuffer and text frames", () => {
  const sent: unknown[] = [];
  const socket = {
    binaryType: "arraybuffer",
    readyState: 1,
    onopen: null,
    onmessage: null,
    onclose: null,
    send(data: unknown) {
      sent.push(data);
    },
    close() {},
    deliver() {},
  } as unknown as RelaySocket;
  guardReadOnly(socket);
  const step1 = new Uint8Array([0, 0, 0]);
  // Raw ArrayBuffer frames are not Uint8Array; the guard must drop them too.
  const raw = (bytes: number[]) => new Uint8Array(bytes).buffer as unknown as Uint8Array;
  socket.send(raw([0, 1, 0]));
  socket.send(raw([0, 2, 0]));
  socket.send(raw([0, 0, 0]));
  socket.send(JSON.stringify({ type: "lease.request" }));
  socket.send(new Uint8Array([1, 0, 0]));
  socket.send(step1);
  assert.deepEqual(sent, [step1]);
});

test("a rejoin or closing frame shows offline, never a stale live note", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "kept");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states);
  await tick();
  await tick();
  assert.deepEqual(last(states), { status: "live", text: "kept", canEdit: true });
  hub.opened[0]!.deliver(JSON.stringify({ type: "rejoin", epoch: 2 }));
  assert.deepEqual(last(states), { status: "offline" });
  v.close();

  const hub2 = new FakeHub();
  hub2.doc.getText("body").insert(0, "kept");
  const states2: NoteViewState[] = [];
  const v2 = viewer(hub2, states2);
  await tick();
  await tick();
  hub2.opened[0]!.deliver(JSON.stringify({ type: "closing" }));
  assert.deepEqual(last(states2), { status: "offline" });
  v2.close();
});

test("a denied note shows denied, not an empty note", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "secret");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states);
  await tick();
  hub.opened[0]!.deliver(JSON.stringify({ type: "denied", reason: "revoked" }));
  assert.deepEqual(last(states), { status: "denied", reason: "revoked" });
  v.close();
});

test("signed out reads as offline and never connects", async () => {
  const hub = new FakeHub();
  const states: NoteViewState[] = [];
  const v = viewer(hub, states, null);
  await tick();
  assert.deepEqual(last(states), { status: "offline" });
  assert.equal(hub.opened.length, 0);
  v.close();
});

test("a dropped connection shows offline, then live again once the relay greets", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "kept");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states);
  await tick();
  await tick();
  hub.opened[0]!.drop();
  assert.deepEqual(last(states), { status: "offline" });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(last(states), { status: "live", text: "kept", canEdit: true });
  v.close();
});

test("the relay's greeting says whether the grant may edit; the view still sends only the handshake", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "text");
  hub.readOnlyTokens.add("tok-ro");
  const viewing: NoteViewState[] = [];
  const v = viewer(hub, viewing, "tok-ro");
  const editing: NoteViewState[] = [];
  const e = viewer(hub, editing, "tok-ed");
  await tick();
  await tick();
  assert.deepEqual(last(viewing), { status: "live", text: "text", canEdit: false });
  assert.deepEqual(last(editing), { status: "live", text: "text", canEdit: true });
  for (const frame of e.sent) assert.equal((frame as Uint8Array)[1], 0, "sync step 1 only");
  v.close();
  e.close();
});

const commentInput = (body: string) => ({ resourceType: "relay_note", resourceId: "key-a", body });

test("a commenter's comments reach the relay; the note text is never sent", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "text");
  hub.commentTokens.add("tok-c");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states, "tok-c");
  await tick();
  await tick();
  assert.deepEqual(last(states), { status: "live", text: "text", canEdit: false });
  const store = v.comments();
  assert.ok(store, "a commenter gets a comment store");
  await store.add({ ...commentInput("nice"), anchor: { quote: "text", prefix: "", suffix: "" } });
  const onHub = await new YjsCommentRepository(hub.doc, { authorId: "hub" }).list("relay_note", "key-a");
  assert.deepEqual(onHub.map((c) => [c.body, c.authorId]), [["nice", "user-v"]]);
  assert.equal(hub.doc.getText("body").toString(), "text");
  v.close();
});

test("a peer's comment shows in a commenter's store", async () => {
  const hub = new FakeHub();
  hub.commentTokens.add("tok-c");
  const v = viewer(hub, [], "tok-c");
  const e = viewer(hub, [], "tok-ed");
  await tick();
  await tick();
  let heard = 0;
  const stop = v.comments()!.subscribe(() => heard++);
  await e.comments()!.add(commentInput("from editor"));
  assert.deepEqual((await v.comments()!.list("relay_note", "key-a")).map((c) => c.body), ["from editor"]);
  assert.ok(heard >= 1);
  stop();
  v.close();
  e.close();
});

test("a view-only grant gets no comment store and sends only the handshake", async () => {
  const hub = new FakeHub();
  hub.readOnlyTokens.add("tok-ro");
  const v = viewer(hub, [], "tok-ro");
  await tick();
  await tick();
  assert.equal(v.comments(), null);
  for (const frame of v.sent) assert.equal((frame as Uint8Array)[1], 0, "sync step 1 only");
  v.close();
});

test("a refused comment leaves the note open, not denied", async () => {
  const hub = new FakeHub();
  hub.doc.getText("body").insert(0, "text");
  hub.commentTokens.add("tok-c");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states, "tok-c");
  await tick();
  await tick();
  hub.opened[0]!.deliver(JSON.stringify({ type: "denied", reason: "read-only" }));
  assert.deepEqual(last(states), { status: "live", text: "text", canEdit: false });
  v.close();
});

test("a view-only grant told read-only still shows denied", async () => {
  const hub = new FakeHub();
  hub.readOnlyTokens.add("tok-ro");
  const states: NoteViewState[] = [];
  const v = viewer(hub, states, "tok-ro");
  await tick();
  await tick();
  hub.opened[0]!.deliver(JSON.stringify({ type: "denied", reason: "read-only" }));
  assert.equal(last(states)!.status, "denied");
  v.close();
});

test("the guard lets doc updates through only while comments are allowed", () => {
  const sent: unknown[] = [];
  let allowed = false;
  const socket = guardReadOnly({ send: (d: unknown) => sent.push(d) } as unknown as RelaySocket, () => allowed);
  const update = new Uint8Array([0, 2, 1, 0]);
  socket.send(update);
  allowed = true;
  socket.send(update);
  socket.send(new Uint8Array([0, 1, 1, 0]));
  socket.send(new Uint8Array([1, 0]));
  socket.send("text");
  assert.deepEqual(sent, [update]);
});

test("the note's title is its first heading", () => {
  assert.equal(firstHeading("intro\n# Plan\n## Later"), "Plan");
  assert.equal(firstHeading("## Title ##\nbody"), "Title");
  assert.equal(firstHeading("no heading here"), null);
});

test("a paper summary's title heading sits behind its region marker", () => {
  const doc = "<!-- wf:generated:metadata --># MT Paper 2\n\n- Authors: A\n<!-- /wf:generated:metadata -->## Summary\n";
  assert.equal(firstHeading(doc), "MT Paper 2");
  assert.equal(firstHeading("<!-- a --> <!-- b -->## Plan"), "Plan");
  assert.equal(firstHeading("<!-- a --> text ## Plan"), null);
  assert.equal(firstHeading("<!-- open ## Plan"), null);
});

// CodeQL: `(<!--.*?-->)*` backtracked exponentially on a line of repeated markers that never reaches a heading.
test("a line of many markers and no heading is read in linear time", () => {
  const line = "<!--" + "--><!--".repeat(30) + "x";
  const t0 = performance.now();
  assert.equal(firstHeading(line), null);
  assert.ok(performance.now() - t0 < 200, "firstHeading took too long");
});

test("a heading with a long run of spaces is read in linear time", () => {
  const line = "# a" + " ".repeat(20000) + "x" + "#".repeat(20000) + " y";
  const t0 = performance.now();
  assert.equal(firstHeading(line)?.slice(-3), "# y");
  assert.ok(performance.now() - t0 < 200, "firstHeading took too long");
});

test("a heading's closing hashes are dropped", () => {
  assert.equal(firstHeading("## Plan ##"), "Plan");
  assert.equal(firstHeading("# Plan#"), "Plan");
  assert.equal(firstHeading("# ##"), null);
  assert.equal(firstHeading("####### Seven"), null);
  assert.equal(firstHeading("#NoSpace\n# Real"), "Real");
});
