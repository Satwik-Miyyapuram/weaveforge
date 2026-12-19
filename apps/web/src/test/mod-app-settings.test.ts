/**
 * Where mods keep their switches and their own settings in the workspace
 * settings file, and how a workspace folder is read as mod files.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { modDataPath, modFilesOf, readModSwitches } from "../lib/mods/app-settings";

test("a mod's own keys sit under modData, apart from the switches", () => {
  assert.deepEqual(modDataPath("mods.word-count.goal"), ["modData", "word-count", "goal"]);
  assert.deepEqual(modDataPath("mods.word-count.a.b"), ["modData", "word-count", "a.b"]);
  assert.equal(modDataPath("other"), null);
});

test("switches read safely: off and empty unless the file says otherwise", () => {
  const file = (values: Record<string, unknown>) => (key: readonly string[]) => values[key.join(".")];
  assert.deepEqual(readModSwitches(file({})), { allowCommunityMods: false, enabled: [] });
  assert.deepEqual(readModSwitches(file({ "mods.allowCommunity": true, "mods.enabled": ["a1", 3, "b2"] })), {
    allowCommunityMods: true,
    enabled: ["a1", "b2"],
  });
  assert.deepEqual(readModSwitches(file({ "mods.allowCommunity": "yes", "mods.enabled": "a1" })), {
    allowCommunityMods: false,
    enabled: [],
  });
});

test("a workspace folder lists its sub-folders by name and reads missing files as null", async () => {
  const files = modFilesOf({
    async list(dir: string) {
      if (dir !== ".weaveforge/mods") throw new Error("missing");
      return [
        { path: ".weaveforge/mods/ab", kind: "dir" },
        { path: ".weaveforge/mods/readme.md", kind: "file" },
      ] as never;
    },
    async readText(path: string) {
      if (path.endsWith("main.js")) return "code";
      throw new Error("not found");
    },
  });
  assert.deepEqual(await files.listDirs(".weaveforge/mods"), ["ab"]);
  assert.deepEqual(await files.listDirs("nope"), []);
  assert.equal(await files.readText("x/main.js"), "code");
  assert.equal(await files.readText("x/styles.css"), null);
});
