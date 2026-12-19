/**
 * 0.9.15: the Overleaf projects shown and pinned are per WeaveForge project, in its settings file.
 * The old browser-wide list seeds the first project that opens the tab, then goes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProjectPrefName, ProjectPrefs } from "@/lib/project-prefs";
import { projectPicksStore } from "../ui/overleaf-project-picks";

function memoryPrefs() {
  const box: Record<string, unknown> = {};
  const prefs: ProjectPrefs = {
    get: async (p: string, name: ProjectPrefName) => box[`${p}:${name}`],
    set: async (p: string, name: ProjectPrefName, value: unknown) => {
      if (value === null || value === undefined) delete box[`${p}:${name}`];
      else box[`${p}:${name}`] = value;
    },
  };
  return { prefs, box };
}

function browserList(ids: string[] | null) {
  const box = { ids };
  return { list: { get: () => box.ids, set: (next: string[] | null) => void (box.ids = next) }, box };
}

test("each project keeps its own list", async () => {
  const { prefs, box } = memoryPrefs();
  const old = browserList(null);
  await projectPicksStore(prefs, "A", "overleafPinned", old.list).set(["p1"]);
  await projectPicksStore(prefs, "B", "overleafPinned", old.list).set(["p2"]);
  assert.deepEqual(box, { "A:overleafPinned": ["p1"], "B:overleafPinned": ["p2"] });
  assert.deepEqual(await projectPicksStore(prefs, "A", "overleafPinned", old.list).get(), ["p1"]);
  await projectPicksStore(prefs, "A", "overleafPinned", old.list).set(null);
  assert.equal(await projectPicksStore(prefs, "A", "overleafPinned", old.list).get(), null);
});

test("the old browser list seeds the first project, then goes", async () => {
  const { prefs, box } = memoryPrefs();
  const old = browserList(["p1", "p2"]);
  assert.deepEqual(await projectPicksStore(prefs, "A", "overleafShown", old.list).get(), ["p1", "p2"]);
  assert.deepEqual(box, { "A:overleafShown": ["p1", "p2"] });
  assert.equal(old.box.ids, null);
  assert.equal(await projectPicksStore(prefs, "B", "overleafShown", old.list).get(), null);
});

test("a value that is not a list of ids reads as nothing chosen", async () => {
  const { prefs } = memoryPrefs();
  await prefs.set("A", "overleafShown", "junk");
  assert.equal(await projectPicksStore(prefs, "A", "overleafShown", browserList(null).list).get(), null);
  await prefs.set("A", "overleafShown", ["p1", 3]);
  assert.deepEqual(await projectPicksStore(prefs, "A", "overleafShown", browserList(null).list).get(), ["p1"]);
});

test("with no project open nothing is kept", async () => {
  const { prefs, box } = memoryPrefs();
  const old = browserList(["p1"]);
  const store = projectPicksStore(prefs, null, "overleafPinned", old.list);
  await store.set(["p9"]);
  assert.equal(await store.get(), null);
  assert.deepEqual(box, {});
  assert.deepEqual(old.box.ids, ["p1"]);
});
