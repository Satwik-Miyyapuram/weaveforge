/**
 * Y3: the row's body is the source of truth and the CRDT log is the live
 * session's copy. Reopening a note reconciles the two: a stale log is rebuilt to
 * a newer body, a log ahead of the body is saved, and when neither can be shown
 * newer both texts are kept.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";

import {
  KEPT_LIVE_TEXT_HEADING,
  SAVED_BODIES_KEPT,
  applyStoredBody,
  markSaved,
  rebuildTo,
  reconcileWithBody,
  savedDigests,
  seedIfEmpty,
  takeStoredBody,
  unmarkSaved,
} from "../domain/seed-document";
import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(async () => {
  await loadTestCore();
});

const digest = (body: string) => readyCore().digestText(body);
const text = (doc: Y.Doc) => doc.getText("body").toString();

/** A document whose live session saved `saved`, then typed on to `live`. */
function sessionDoc(saved: string, live = saved): Y.Doc {
  const doc = new Y.Doc();
  seedIfEmpty(doc, saved);
  markSaved(doc, digest(saved));
  const yText = doc.getText("body");
  if (live !== saved) {
    yText.delete(0, yText.length);
    yText.insert(0, live);
  }
  return doc;
}

test("reconcile: an empty document takes the body and is clean", () => {
  const doc = new Y.Doc();
  const result = reconcileWithBody(doc, "stored", digest);
  assert.deepEqual(result, { saved: "stored", dirty: false });
  assert.equal(text(doc), "stored");
  assert.deepEqual(savedDigests(doc), [digest("stored")]);
});

test("reconcile: an empty document and an empty body stay empty", () => {
  const doc = new Y.Doc();
  assert.deepEqual(reconcileWithBody(doc, "", digest), { saved: "", dirty: false });
  assert.equal(text(doc), "");
  assert.deepEqual(savedDigests(doc), []);
});

test("reconcile: the same text is kept untouched", () => {
  const doc = sessionDoc("same");
  const before = Y.encodeStateVector(doc);
  assert.deepEqual(reconcileWithBody(doc, "same", digest), { saved: "same", dirty: false });
  assert.deepEqual(Y.encodeStateVector(doc), before, "no new operation");
});

test("reconcile: a log ahead of a body it saved is kept and marked dirty", () => {
  // The session saved "v1", typed on, and closed before the next save landed.
  const doc = sessionDoc("v1", "v1 and more");
  const result = reconcileWithBody(doc, "v1", digest);
  assert.deepEqual(result, { saved: "v1", dirty: true });
  assert.equal(text(doc), "v1 and more", "the unsaved typing survives");
});

test("reconcile: a body changed elsewhere rebuilds the stale log", () => {
  // The log holds what the session saved; the assistant then rewrote the row.
  const doc = sessionDoc("first draft");
  const result = reconcileWithBody(doc, "rewritten by the assistant", digest);
  assert.deepEqual(result, { saved: "rewritten by the assistant", dirty: false });
  assert.equal(text(doc), "rewritten by the assistant");
  assert.ok(savedDigests(doc).includes(digest("rewritten by the assistant")));
});

test("reconcile: a newer body is never overwritten by the log", () => {
  const doc = sessionDoc("old");
  reconcileWithBody(doc, "new", digest);
  // Reopening again agrees and changes nothing.
  assert.deepEqual(reconcileWithBody(doc, "new", digest), { saved: "new", dirty: false });
  assert.equal(text(doc), "new");
});

test("reconcile: when both changed, the body wins and the live lines are kept", () => {
  // Saved "a", typed "a\nlive line", never saved; elsewhere the body became "b".
  const doc = sessionDoc("a", "a\nlive line");
  const result = reconcileWithBody(doc, "b", digest);
  assert.equal(result.saved, "b");
  assert.equal(result.dirty, true, "the kept block is saved");
  assert.equal(text(doc), `b\n\n${KEPT_LIVE_TEXT_HEADING}\n\na\nlive line\n`);
});

test("reconcile: a body set back to an older save keeps both texts, never the log alone", () => {
  // The session saved "v1", then "v2"; elsewhere the file went back to "v1" (an undo, a git checkout). The
  // body is a save of this document, but not its newest, so the log is not shown newer: the body wins and
  // the log's lines it lacks are kept.
  const doc = sessionDoc("v1");
  rebuildTo(doc, "v2");
  markSaved(doc, digest("v2"));
  const result = reconcileWithBody(doc, "v1", digest);
  assert.equal(result.saved, "v1");
  assert.equal(result.dirty, true, "the kept block is saved");
  assert.equal(text(doc), `v1

${KEPT_LIVE_TEXT_HEADING}

v2
`);
});

test("reconcile: a legacy document with no marks keeps its differing lines once", () => {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "shared\nonly in the log");
  const first = reconcileWithBody(doc, "shared\nonly in the row", digest);
  assert.equal(first.dirty, true);
  const kept = text(doc);
  assert.equal(kept, `shared\nonly in the row\n\n${KEPT_LIVE_TEXT_HEADING}\n\nonly in the log\n`);

  // The kept text is saved; reopening against it nests nothing.
  markSaved(doc, digest(kept));
  assert.deepEqual(reconcileWithBody(doc, kept, digest), { saved: kept, dirty: false });
  assert.equal(text(doc), kept);
});

test("reconcile: a log whose lines the body already has is rebuilt with no block", () => {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "one\ntwo");
  const result = reconcileWithBody(doc, "one\ntwo\nthree", digest);
  assert.deepEqual(result, { saved: "one\ntwo\nthree", dirty: false });
  assert.equal(text(doc), "one\ntwo\nthree");
});

test("reconcile: two clients rebuilding the same state agree on one copy", () => {
  const origin = sessionDoc("stale body");
  const alice = new Y.Doc();
  const bob = new Y.Doc();
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(origin));
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(origin));

  reconcileWithBody(alice, "fresh body", digest);
  reconcileWithBody(bob, "fresh body", digest);
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(bob));
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(alice));

  assert.equal(text(alice), "fresh body", "the rebuild is not applied twice");
  assert.equal(text(bob), "fresh body");
});

test("markSaved: remembers each digest once and only the newest ones", () => {
  const doc = new Y.Doc();
  markSaved(doc, "d0");
  markSaved(doc, "d0");
  assert.deepEqual(savedDigests(doc), ["d0"]);
  for (let i = 1; i <= SAVED_BODIES_KEPT + 3; i += 1) markSaved(doc, `d${i}`);
  const kept = savedDigests(doc);
  assert.equal(kept.length, SAVED_BODIES_KEPT);
  assert.equal(kept[kept.length - 1], `d${SAVED_BODIES_KEPT + 3}`);
  assert.ok(!kept.includes("d0"), "the oldest fell off");
});

test("rebuildTo: the same state vector with different deletes still converges", () => {
  // A delete adds no clock, so these two states share a state vector.
  const origin = new Y.Doc();
  origin.clientID = 7;
  origin.getText("body").insert(0, "abcdef");
  const alice = new Y.Doc();
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(origin));
  origin.getText("body").delete(1, 1);
  const bob = new Y.Doc();
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(origin));
  assert.deepEqual(Y.encodeStateVector(alice), Y.encodeStateVector(bob));

  // Alice inserts "X", Bob "bX": one id for two different operations.
  rebuildTo(alice, "abXdef");
  rebuildTo(bob, "abXdef");
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(bob));
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(alice));

  assert.equal(text(alice), text(bob), "both peers hold the same text");
});

test("markSaved: saving an old body again makes it the newest", () => {
  const doc = new Y.Doc();
  markSaved(doc, "d0");
  for (let i = 1; i < SAVED_BODIES_KEPT; i += 1) markSaved(doc, `d${i}`);
  markSaved(doc, "d0");
  markSaved(doc, "new");
  const kept = savedDigests(doc);
  assert.equal(kept.length, SAVED_BODIES_KEPT);
  assert.equal(kept[kept.length - 2], "d0", "d0 moved to the end, not dropped");
  assert.ok(!kept.includes("d1"), "the oldest other digest fell off");
  assert.equal(new Set(kept).size, kept.length);
});

test("markSaved: concurrent marks of one digest collapse to one", () => {
  const alice = new Y.Doc();
  const bob = new Y.Doc();
  markSaved(alice, "same");
  markSaved(bob, "same");
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(bob));
  markSaved(alice, "next");
  assert.deepEqual(savedDigests(alice), ["same", "next"]);
});

test("applyStoredBody: the store's merge reaches the document without undoing later typing", () => {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "line one\nline two");
  const sent = Y.encodeStateAsUpdate(doc);
  // Typed while the save was in flight.
  doc.getText("body").insert(0, "new top\n");
  // The store merged a line someone else had saved.
  applyStoredBody(doc, sent, "line one\nline two\ntheir line");
  assert.equal(text(doc), "new top\nline one\nline two\ntheir line");
});

test("applyStoredBody: two peers applying one stored body converge on one copy", () => {
  const alice = new Y.Doc();
  alice.getText("body").insert(0, "base");
  const bob = new Y.Doc();
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(alice));
  const sent = Y.encodeStateAsUpdate(alice);
  applyStoredBody(alice, sent, "base plus");
  applyStoredBody(bob, sent, "base plus");
  Y.applyUpdate(alice, Y.encodeStateAsUpdate(bob));
  Y.applyUpdate(bob, Y.encodeStateAsUpdate(alice));
  assert.equal(text(alice), "base plus");
  assert.equal(text(bob), "base plus");
});

test("unmarkSaved: a save that failed is no longer claimed", () => {
  const doc = new Y.Doc();
  markSaved(doc, "kept");
  markSaved(doc, "failed");
  unmarkSaved(doc, "failed");
  assert.deepEqual(savedDigests(doc), ["kept"]);
});

test("a body stored from outside replaces the open text, as one already saved", () => {
  const doc = new Y.Doc();
  seedIfEmpty(doc, "first line");
  const outside = "first line\n\nadded outside";
  assert.equal(takeStoredBody(doc, outside, digest), true);
  assert.equal(text(doc), outside);
  assert.ok(savedDigests(doc).includes(digest(outside)));
});

test("a stored body the open text already holds changes nothing", () => {
  const doc = new Y.Doc();
  seedIfEmpty(doc, "same");
  const before = Y.encodeStateVector(doc);
  assert.equal(takeStoredBody(doc, "same", digest), false);
  assert.deepEqual(Y.encodeStateVector(doc), before);
});
