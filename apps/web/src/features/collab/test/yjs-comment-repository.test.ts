/**
 * 0.9.12 files sharing: comments on a shared note live in the shared doc's
 * `comments` array, so they travel with the note over the relay and never touch
 * the note text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";

import { COMMENT_ORIGIN, YjsCommentRepository } from "../infrastructure/yjs-comment-repository";

function setup(authorId = "user-a") {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "hello world");
  let n = 0;
  const repo = new YjsCommentRepository(doc, {
    authorId,
    now: () => new Date(1_700_000_000_000 + n * 1000),
    newId: () => `c${++n}`,
  });
  return { doc, repo };
}

const input = (body: string, extra: Record<string, unknown> = {}) => ({
  resourceType: "relay_note",
  resourceId: "key-a",
  body,
  ...extra,
});

test("a new doc has no comments", async () => {
  const { repo } = setup();
  assert.deepEqual(await repo.list("relay_note", "key-a"), []);
});

test("added comments list oldest first with author, anchor and resource", async () => {
  const { repo } = setup();
  const anchor = { quote: "world", prefix: "hello ", suffix: "" };
  const first = await repo.add(input("on world", { anchor }));
  await repo.add(input("page level"));
  const list = await repo.list("relay_note", "key-a");
  assert.deepEqual(
    list.map((c) => [c.id, c.body, c.authorId, c.resourceType, c.resourceId, c.parentId ?? null, c.resolvedAt ?? null]),
    [
      ["c1", "on world", "user-a", "relay_note", "key-a", null, null],
      ["c2", "page level", "user-a", "relay_note", "key-a", null, null],
    ],
  );
  assert.deepEqual(list[0]!.anchor, anchor);
  assert.equal(list[1]!.anchor ?? null, null);
  assert.equal(first.createdAt, new Date(1_700_000_001_000).toISOString());
});

test("an id and time given by the caller are kept", async () => {
  const { repo } = setup();
  await repo.add(input("x", { id: "given", createdAt: "2026-01-01T00:00:00.000Z" }));
  const [c] = await repo.list("relay_note", "key-a");
  assert.equal(c!.id, "given");
  assert.equal(c!.createdAt, "2026-01-01T00:00:00.000Z");
});

test("a reply points at its thread root", async () => {
  const { repo } = setup();
  const root = await repo.add(input("root"));
  await repo.add(input("reply", { parentId: root.id }));
  const list = await repo.list("relay_note", "key-a");
  assert.equal(list[1]!.parentId, root.id);
});

test("resolving sets and clears the time on the root", async () => {
  const { repo } = setup();
  const root = await repo.add(input("root"));
  const at = await repo.setResolved(root.id, true);
  assert.ok(at);
  assert.equal((await repo.list("relay_note", "key-a"))[0]!.resolvedAt, at);
  assert.equal(await repo.setResolved(root.id, false), null);
  assert.equal((await repo.list("relay_note", "key-a"))[0]!.resolvedAt ?? null, null);
});

test("removing a root removes its replies; removing a reply keeps the root", async () => {
  const { repo } = setup();
  const a = await repo.add(input("a"));
  const r1 = await repo.add(input("r1", { parentId: a.id }));
  await repo.add(input("r2", { parentId: a.id }));
  const b = await repo.add(input("b"));
  await repo.remove(r1.id);
  assert.deepEqual((await repo.list("relay_note", "key-a")).map((c) => c.body), ["a", "r2", "b"]);
  await repo.remove(a.id);
  assert.deepEqual((await repo.list("relay_note", "key-a")).map((c) => c.id), [b.id]);
  await repo.remove("missing");
});

test("an unknown id cannot be resolved", async () => {
  const { repo } = setup();
  await assert.rejects(repo.setResolved("missing", true), /not found/i);
});

test("comment writes leave the note text alone and carry the comment origin", async () => {
  const { doc, repo } = setup();
  const origins: unknown[] = [];
  doc.on("update", (_u: Uint8Array, origin: unknown) => origins.push(origin));
  const root = await repo.add(input("x"));
  await repo.setResolved(root.id, true);
  await repo.remove(root.id);
  assert.equal(doc.getText("body").toString(), "hello world");
  assert.deepEqual(origins, [COMMENT_ORIGIN, COMMENT_ORIGIN, COMMENT_ORIGIN]);
});

test("a peer's comments arrive and subscribers hear about them", async () => {
  const { doc, repo } = setup();
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
  const peerRepo = new YjsCommentRepository(peer, { authorId: "user-b" });
  let heard = 0;
  const stop = repo.subscribe(() => heard++);
  peer.on("update", (u: Uint8Array) => Y.applyUpdate(doc, u));
  await peerRepo.add(input("from b"));
  const list = await repo.list("relay_note", "key-a");
  assert.equal(list.length, 1);
  assert.equal(list[0]!.authorId, "user-b");
  assert.ok(heard >= 1);
  stop();
  await peerRepo.add(input("again"));
  const before = heard;
  await peerRepo.add(input("third"));
  assert.equal(heard, before);
});

test("malformed entries in the array are skipped, not shown", async () => {
  const { doc, repo } = setup();
  const arr = doc.getArray<unknown>("comments");
  arr.push(["not a map"]);
  const bad = new Y.Map<unknown>();
  arr.push([bad]);
  bad.set("body", "no id");
  await repo.add(input("good"));
  assert.deepEqual((await repo.list("relay_note", "key-a")).map((c) => c.body), ["good"]);
});
