/**
 * 0.9.15: small per-project UI choices (cite format, Overleaf picks) live in the project's
 * settings file. The first read seeds a project from the old browser key.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readProjectPref, type ProjectPrefName, type ProjectPrefs } from "../project-prefs";

function memoryPrefs(start: Record<string, unknown> = {}) {
  const box: Record<string, unknown> = { ...start };
  const prefs: ProjectPrefs = {
    get: async (projectId: string, name: ProjectPrefName) => box[`${projectId}:${name}`],
    set: async (projectId: string, name: ProjectPrefName, value: unknown) => {
      if (value === undefined) delete box[`${projectId}:${name}`];
      else box[`${projectId}:${name}`] = value;
    },
  };
  return { prefs, box };
}

test("the project's own value wins and the old key is left alone", async () => {
  const { prefs } = memoryPrefs({ "A:citeFormat": "latex" });
  let dropped = false;
  const value = await readProjectPref(prefs, "A", "citeFormat", { read: () => "pandoc", drop: () => void (dropped = true) });
  assert.equal(value, "latex");
  assert.equal(dropped, false);
});

test("a project with no value takes the old key's value, writes it, then drops the old key", async () => {
  const { prefs, box } = memoryPrefs();
  let dropped = false;
  const value = await readProjectPref(prefs, "A", "citeFormat", { read: () => "pandoc", drop: () => void (dropped = true) });
  assert.equal(value, "pandoc");
  assert.deepEqual(box, { "A:citeFormat": "pandoc" });
  assert.equal(dropped, true);
});

test("with no old value nothing is written", async () => {
  const { prefs, box } = memoryPrefs();
  assert.equal(await readProjectPref(prefs, "A", "overleafShown", { read: () => null, drop: () => assert.fail("no drop") }), undefined);
  assert.equal(await readProjectPref(prefs, "A", "overleafShown"), undefined);
  assert.deepEqual(box, {});
});
