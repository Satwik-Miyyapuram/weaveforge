import { before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { linksHereCount, linksHereLabel, relinkRenamed, type RelinkStore } from "../application/relink";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

function memoryStore(bodies: Record<string, string | null>) {
  const saves: { id: string; body: string; baseBody: string }[] = [];
  const store: RelinkStore = {
    getBody: async (id) => bodies[id] ?? null,
    saveBody: async (id, body, baseBody) => {
      saves.push({ id, body, baseBody });
    },
  };
  return { store, saves };
}

test("the rename hint counts the notes that link here, and says nothing for none", () => {
  assert.equal(linksHereLabel(0), null);
  assert.equal(linksHereLabel(1), "1 note links here");
  assert.equal(linksHereLabel(3), "3 notes link here");
});

test("linksHereCount counts other notes only, case-insensitively", () => {
  const docs = [
    { kind: "vault_page", id: "a", title: "Alpha", body: "self [[Alpha]]" },
    { kind: "vault_page", id: "b", title: "B", body: "see [[alpha]]" },
    { kind: "vault_page", id: "c", title: "C", body: "no link" },
    { kind: "paper", id: "p", title: "P", body: "[[Alpha]]" },
  ];
  assert.equal(linksHereCount(docs, "a"), 1);
  assert.equal(linksHereCount(docs, "missing"), 0);
});

test("a rename rewrites [[Old]], [[Old|alias]] and [[Old#heading]] in the full bodies", async () => {
  const { store, saves } = memoryStore({
    b: "see [[Old]] and [[old|the old one]] and [[Old#Part]]",
    c: "nothing here",
  });
  const changed = await relinkRenamed(["b", "c"], "Old", "New", store);
  assert.deepEqual(changed, ["b"]);
  assert.deepEqual(saves, [
    {
      id: "b",
      body: "see [[New]] and [[New|the old one]] and [[New#Part]]",
      baseBody: "see [[Old]] and [[old|the old one]] and [[Old#Part]]",
    },
  ]);
});

test("a link past the preview cut is still rewritten: bodies come from the store", async () => {
  const long = `${"x".repeat(400)} [[Old]]`;
  const { store, saves } = memoryStore({ b: long });
  await relinkRenamed(["b"], "Old", "New", store);
  assert.equal(saves[0]?.body, `${"x".repeat(400)} [[New]]`);
});

test("a rename that keeps the same title key writes nothing", async () => {
  const { store, saves } = memoryStore({ b: "[[Old]]" });
  assert.deepEqual(await relinkRenamed(["b"], "Old", "old", store), []);
  assert.deepEqual(await relinkRenamed(["b"], "Old", "  ", store), []);
  assert.equal(saves.length, 0);
});

test("a note gone from the store is skipped, and one failed save does not stop the rest", async () => {
  const bodies: Record<string, string | null> = { a: null, b: "[[Old]]", c: "[[Old]]" };
  const saved: string[] = [];
  const store: RelinkStore = {
    getBody: async (id) => bodies[id] ?? null,
    saveBody: async (id) => {
      if (id === "b") throw new Error("disk full");
      saved.push(id);
    },
  };
  assert.deepEqual(await relinkRenamed(["a", "b", "c"], "Old", "New", store), ["c"]);
  assert.deepEqual(saved, ["c"]);
});

test("the screen relinks after a rename and the explorer shows the hint while renaming", () => {
  // The rename handlers moved out of the screen into use-explorer-node-actions.
  const screen = readFileSync(new URL("../ui/use-explorer-node-actions.ts", import.meta.url), "utf8");
  assert.match(screen, /relinkRenamed\(/);
  assert.match(screen, /linksHereCount\(/);
  const panel = readFileSync(new URL("../ui/explorer-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /linksHereLabel\(/);
  assert.match(panel, /explorer-links-here/);
});
