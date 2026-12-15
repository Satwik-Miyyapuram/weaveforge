import { test } from "node:test";
import assert from "node:assert/strict";
import { findMods, MODS_DIR, startMod, type ModFiles, type ModModule } from "../src/loader.js";
import { toolPermission, type ModApi } from "../src/api.js";

function manifest(id: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id,
    name: id,
    version: "1.0.0",
    minAppVersion: "0.9.14",
    permissions: [],
    platforms: ["desktop"],
    entry: "main.js",
    ...extra,
  });
}

function files(tree: Record<string, string>): ModFiles {
  return {
    async listDirs(dir) {
      const prefix = `${dir}/`;
      const names = Object.keys(tree)
        .filter((p) => p.startsWith(prefix))
        .map((p) => p.slice(prefix.length).split("/")[0]!);
      return [...new Set(names)];
    },
    async readText(path) {
      return tree[path] ?? null;
    },
  };
}

const ctx = { appVersion: "0.9.14", platform: "desktop" as const, allowCommunityMods: true, enabled: ["mod-a", "mod-b"] };

test("nothing loads while community mods are not allowed", async () => {
  const tree = { [`${MODS_DIR}/mod-a/manifest.json`]: manifest("mod-a") };
  const found = await findMods(files(tree), { ...ctx, allowCommunityMods: false });
  assert.deepEqual(found, []);
});

test("enabled mods with a good manifest are ready; disabled ones are skipped", async () => {
  const tree = {
    [`${MODS_DIR}/mod-a/manifest.json`]: manifest("mod-a"),
    [`${MODS_DIR}/mod-c/manifest.json`]: manifest("mod-c"),
  };
  const found = await findMods(files(tree), ctx);
  assert.deepEqual(found.map((m) => [m.folder, m.status]), [["mod-a", "ready"]]);
});

test("a broken mod is reported with its reasons, never thrown", async () => {
  const tree = {
    [`${MODS_DIR}/mod-a/manifest.json`]: "{not json",
    [`${MODS_DIR}/mod-b/manifest.json`]: manifest("mod-b", { minAppVersion: "2.0.0" }),
  };
  const found = await findMods(files(tree), ctx);
  assert.deepEqual(found.map((m) => m.status), ["error", "error"]);
  assert.match(found[0]!.errors.join(), /JSON/);
  assert.match(found[1]!.errors.join(), /2\.0\.0/);
});

test("a missing manifest and a wrong platform are errors", async () => {
  const tree = {
    [`${MODS_DIR}/mod-a/main.js`]: "",
    [`${MODS_DIR}/mod-b/manifest.json`]: manifest("mod-b", { platforms: ["phone"] }),
  };
  const found = await findMods(files(tree), ctx);
  assert.deepEqual(found.map((m) => m.status), ["error", "error"]);
});

test("no mods folder means no mods", async () => {
  assert.deepEqual(await findMods(files({}), ctx), []);
});

function fakeApi(): ModApi {
  return {} as ModApi;
}

test("startMod runs onload and the disposer runs onunload and the mod's disposers", async () => {
  const calls: string[] = [];
  const mod: ModModule = {
    onload(_api, track) {
      calls.push("load");
      track(() => calls.push("dispose"));
    },
    onunload() {
      calls.push("unload");
    },
  };
  const stop = await startMod(mod, fakeApi());
  assert.equal(stop.ok, true);
  if (stop.ok) stop.stop();
  assert.deepEqual(calls, ["load", "unload", "dispose"]);
});

test("a mod whose onload throws is cleaned up and reported", async () => {
  const calls: string[] = [];
  const mod: ModModule = {
    onload(_api, track) {
      track(() => calls.push("dispose"));
      throw new Error("boom");
    },
  };
  const result = await startMod(mod, fakeApi());
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /boom/);
  assert.deepEqual(calls, ["dispose"]);
});

test("a throwing disposer does not stop the others", async () => {
  const calls: string[] = [];
  const mod: ModModule = {
    onload(_api, track) {
      track(() => {
        throw new Error("x");
      });
      track(() => calls.push("second"));
    },
  };
  const result = await startMod(mod, fakeApi());
  if (result.ok) result.stop();
  assert.deepEqual(calls, ["second"]);
});

test("tool permissions: reads need files:read, suggestions need files:write", () => {
  assert.equal(toolPermission("search_workspace"), "files:read");
  assert.equal(toolPermission("get_source_excerpt"), "files:read");
  assert.equal(toolPermission("suggest_create_vault_note"), "files:write");
});
