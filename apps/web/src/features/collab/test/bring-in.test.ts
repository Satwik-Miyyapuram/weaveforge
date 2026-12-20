/**
 * 0.9.12 files sharing: the owner's note file stays as it was while the note is
 * shared, and "Bring changes in" merges the shared copy back three ways (base =
 * the body when sharing started or at the last bring-in).
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { ShareBases, applyBringIn, noteBringIn, planBringIn } from "../application/bring-in";
import { ShareHistory } from "../application/share-history";

before(async () => {
  await loadTestCore();
});

test("a guest edit and an owner edit on different lines bring in cleanly", () => {
  const plan = planBringIn("a\nb\nc", "A\nb\nc", "a\nb\nC");
  assert.deepEqual(plan, { kind: "clean", text: "A\nb\nC" });
});

test("both changing the same line is a conflict with blocks to pick", () => {
  const plan = planBringIn("a\nb\nc", "a\nmine\nc", "a\ntheirs\nc");
  assert.deepEqual(plan, {
    kind: "conflict",
    blocks: [
      { kind: "same", lines: ["a"] },
      { kind: "conflict", mine: ["mine"], theirs: ["theirs"] },
      { kind: "same", lines: ["c"] },
    ],
  });
});

test("with no base kept (shared before 0.9.12) a difference is one whole conflict", () => {
  assert.deepEqual(planBringIn(null, "same", "same"), { kind: "clean", text: "same" });
  assert.deepEqual(planBringIn(null, "x\ny", "x\nz"), {
    kind: "conflict",
    blocks: [{ kind: "conflict", mine: ["x", "y"], theirs: ["x", "z"] }],
  });
});

test("the base is kept once per share key, under the local folder", async () => {
  const fs = new MemoryWorkspaceFs();
  const bases = new ShareBases(fs);
  assert.equal(await bases.read("k1"), null);
  assert.equal(await bases.keepFirst("k1", "first"), true);
  assert.equal(await bases.keepFirst("k1", "second"), false, "a second share keeps the first base");
  assert.equal(await bases.read("k1"), "first");
  assert.equal(await fs.readText(".weaveforge/local/share-base/k1.md"), "first");
  await bases.write("k1", "moved on");
  assert.equal(await bases.read("k1"), "moved on");
  await bases.drop("k1");
  await bases.drop("k1");
  assert.equal(await bases.read("k1"), null);
});

test("bringing in writes the merged body, then moves the base to the shared text", async () => {
  const fs = new MemoryWorkspaceFs();
  const bases = new ShareBases(fs);
  const calls: string[] = [];
  await applyBringIn({
    notes: { update: async (id: string, input: { body?: string }) => void calls.push(`${id}=${input.body}`) },
    bases,
    noteId: "Thesis/Idea.md",
    key: "k1",
    text: "merged",
    shared: "shared now",
  });
  assert.deepEqual(calls, ["Thesis/Idea.md=merged"]);
  assert.equal(await bases.read("k1"), "shared now");
});

test("a failed note write leaves the base where it was", async () => {
  const fs = new MemoryWorkspaceFs();
  const bases = new ShareBases(fs);
  await bases.write("k1", "old base");
  await assert.rejects(
    applyBringIn({
      notes: {
        update: async () => {
          throw new Error("disk full");
        },
      },
      bases,
      noteId: "n",
      key: "k1",
      text: "merged",
      shared: "shared",
    }),
    /disk full/,
  );
  assert.equal(await bases.read("k1"), "old base");
});

function noteFakes(body: string, key: string | null) {
  const fs = new MemoryWorkspaceFs();
  const bases = new ShareBases(fs);
  let now = 1_700_000_000_000;
  const history = new ShareHistory(fs, () => (now += 1000));
  const files = new Map([["Thesis/Idea.md", body]]);
  const notes = {
    getById: async (id: string) => (files.has(id) ? { body: files.get(id)! } : null),
    update: async (id: string, input: { body?: string }) => void files.set(id, input.body ?? ""),
  };
  const state = { key, unshared: [] as string[], relayDown: false };
  const keys = {
    find: async () => state.key,
    clear: async () => void (state.key = null),
  };
  const relay = {
    unshare: async (k: string) => {
      if (state.relayDown) throw new Error("relay down");
      state.unshared.push(k);
    },
  };
  return { bases, history, files, state, bringIn: noteBringIn({ keys, notes, bases, history, relay }, "Thesis/Idea.md") };
}

test("a shared note plans against its kept base and its file now", async () => {
  const { bases, bringIn } = noteFakes("A\nb\nc", "k1");
  await bases.write("k1", "a\nb\nc");
  assert.deepEqual(await bringIn.plan("a\nb\nC"), { kind: "clean", text: "A\nb\nC" });
});

test("a note that is not shared has nothing to bring in", async () => {
  const { bringIn } = noteFakes("x", null);
  assert.equal(await bringIn.plan("y"), null);
});

test("applying writes the file and moves the base, so a second bring-in of the same copy is a no-op", async () => {
  const { bases, files, bringIn } = noteFakes("A\nb\nc", "k1");
  await bases.write("k1", "a\nb\nc");
  await bringIn.apply("A\nb\nC", "a\nb\nC");
  assert.equal(files.get("Thesis/Idea.md"), "A\nb\nC");
  assert.equal(await bases.read("k1"), "a\nb\nC");
  assert.deepEqual(await bringIn.plan("a\nb\nC"), { kind: "clean", text: "A\nb\nC" });
});

test("applying to a note that lost its key writes nothing", async () => {
  const { files, bringIn } = noteFakes("mine", null);
  await assert.rejects(bringIn.apply("merged", "shared"), /not shared/);
  assert.equal(files.get("Thesis/Idea.md"), "mine");
});

test("stopping deletes the shared copy, then drops the key and the base; the file is untouched", async () => {
  const { bases, files, state, bringIn } = noteFakes("mine", "k1");
  await bases.write("k1", "base");
  assert.equal(await bringIn.stop(), "mine");
  assert.deepEqual(state.unshared, ["k1"]);
  assert.equal(state.key, null);
  assert.equal(await bases.read("k1"), null);
  assert.equal(files.get("Thesis/Idea.md"), "mine");
});

test("when the relay cannot delete the copy, the key and base stay so stopping can be retried", async () => {
  const { bases, state, bringIn } = noteFakes("mine", "k1");
  await bases.write("k1", "base");
  state.relayDown = true;
  await assert.rejects(bringIn.stop(), /relay down/);
  assert.equal(state.key, "k1");
  assert.equal(await bases.read("k1"), "base");
});

test("stopping a note that is not shared does nothing", async () => {
  const { state, bringIn } = noteFakes("mine", null);
  await bringIn.stop();
  assert.deepEqual(state.unshared, []);
});

test("bringing in keeps the shared copy as a version first", async () => {
  const { bases, history, bringIn } = noteFakes("A\nb\nc", "k1");
  await bases.write("k1", "a\nb\nc");
  await bringIn.apply("A\nb\nC", "a\nb\nC");
  const versions = await bringIn.versions();
  assert.deepEqual(versions.map((v) => v.reason), ["bring-in"]);
  assert.equal(await history.read("k1", versions[0]!.id), "a\nb\nC");
});

test("opening the shared copy keeps a version only when it changed", async () => {
  const { bringIn } = noteFakes("x", "k1");
  await bringIn.keep("opened", "one");
  await bringIn.keep("opened", "one");
  await bringIn.keep("opened", "two");
  assert.deepEqual((await bringIn.versions()).map((v) => v.reason), ["opened", "opened"]);
});

test("restoring returns the old text and keeps the copy it replaces as a version", async () => {
  const { bringIn } = noteFakes("x", "k1");
  await bringIn.keep("shared", "good");
  const [good] = await bringIn.versions();
  assert.equal(await bringIn.restore(good!.id, "vandalised"), "good");
  const versions = await bringIn.versions();
  assert.deepEqual(versions.map((v) => v.reason), ["restore", "shared"]);
  assert.equal(await bringIn.version(versions[0]!.id), "vandalised");
});

test("restoring a version that is gone is refused", async () => {
  const { bringIn } = noteFakes("x", "k1");
  await assert.rejects(bringIn.restore("1700000000000-shared", "now"), /no longer kept/);
});

test("a note that is not shared has no versions and keeps none", async () => {
  const { history, bringIn } = noteFakes("x", null);
  await bringIn.keep("opened", "text");
  assert.deepEqual(await bringIn.versions(), []);
  assert.deepEqual(await history.list("k1"), []);
});

test("stopping drops the history with the base", async () => {
  const { history, bringIn } = noteFakes("mine", "k1");
  await bringIn.keep("shared", "v1");
  await bringIn.stop();
  assert.deepEqual(await history.list("k1"), []);
});

test("a project's base lives in that project's local folder (0.9.15)", async () => {
  const fs = new MemoryWorkspaceFs();
  const bases = new ShareBases(fs, async () => "Thesis");
  await bases.keepFirst("k1", "first");
  assert.equal(await fs.readText("Thesis/.weaveforge/local/share-base/k1.md"), "first");
  assert.equal(await fs.stat(".weaveforge/local/share-base"), null);
  await bases.drop("k1");
  assert.equal(await bases.read("k1"), null);
});
