/**
 * 0.9.12 files sharing: a recipient with an edit grant co-edits the shared copy
 * over the relay only; nothing of theirs is kept as a file or a CRDT log.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { noFileSave, recipientSession } from "../application/recipient-session";

test("the recipient session joins the share key on the relay and can not bring in", async () => {
  const token = async () => "t";
  const session = recipientSession({ origin: "https://relay.test", token }, "key-a");
  assert.equal(session.relay?.origin, "https://relay.test");
  assert.equal(session.relay?.token, token);
  assert.equal(await session.relay?.shareKey(), "key-a");
  assert.equal(session.relay?.bringIn, undefined);
  assert.equal(session.local, undefined);
});

test("the recipient session has no CRDT log to write to", async () => {
  const session = recipientSession({ origin: "o", token: async () => null }, "k");
  await assert.rejects(session.crdtStore.append({} as never), /no CRDT log/);
  await assert.rejects(session.crdtUpdateStore.compact({} as never), /no CRDT log/);
});

test("saving a recipient's body writes nothing", async () => {
  assert.equal(await noFileSave(), undefined);
});
