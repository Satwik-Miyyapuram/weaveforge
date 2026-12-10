/**
 * The mod runtime: finds the workspace's mods, starts the enabled ones and
 * keeps a status row per mod. A mod that fails is a row with its error, never
 * a broken app.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ModHost, ModManifest } from "@weaveforge/mod-api";

import { createModRuntime, type ModRuntimeDeps } from "../lib/mods/runtime";

function manifest(id: string, extra: Partial<ModManifest> = {}): string {
  return JSON.stringify({
    id,
    name: id.toUpperCase(),
    version: "1.0.0",
    minAppVersion: "0.9.0",
    permissions: ["files:read"],
    platforms: ["desktop"],
    entry: "main.js",
    ...extra,
  });
}

function setup(files: Record<string, string>, switches = { allowCommunityMods: true, enabled: ["ma", "mb"] }) {
  const events: string[] = [];
  const modules = new Map<string, unknown>();
  const host = (_m: ModManifest, report: (e: unknown) => void): ModHost =>
    ({
      callTool: async () => null,
      getSetting: () => undefined,
      setSetting: () => {},
      reportError: (_id: string, e: unknown) => report(e),
      registerCommand: (c: { id: string }) => {
        events.push(`+${c.id}`);
        return () => events.push(`-${c.id}`);
      },
    }) as unknown as ModHost;
  const deps: ModRuntimeDeps = {
    files: () => ({
      async listDirs(dir) {
        const prefix = `${dir}/`;
        return [...new Set(Object.keys(files).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length).split("/")[0]!))];
      },
      async readText(path) {
        return files[path] ?? null;
      },
    }),
    appVersion: "0.9.14",
    platform: "desktop",
    switches: () => switches,
    host,
    importCode: async (code) => {
      if (!modules.has(code)) throw new Error(`SyntaxError in ${code}`);
      return modules.get(code);
    },
    addStyle: (id) => {
      events.push(`css+${id}`);
      return () => events.push(`css-${id}`);
    },
  };
  return { deps, events, modules, switches };
}

const DIR = ".weaveforge/mods";

test("off by default: nothing starts, but installed mods are listed as off", async () => {
  const s = setup({ [`${DIR}/ma/manifest.json`]: manifest("ma"), [`${DIR}/ma/main.js`]: "A" }, { allowCommunityMods: false, enabled: ["ma"] });
  const rt = createModRuntime(s.deps);
  await rt.reload();
  assert.deepEqual(rt.list().map((r) => [r.id, r.state]), [["ma", "off"]]);
  assert.equal(rt.list()[0]!.name, "MA");
  assert.deepEqual(s.events, []);
});

test("an enabled mod starts with its styles; a disabled one stays off", async () => {
  const s = setup({
    [`${DIR}/ma/manifest.json`]: manifest("ma"),
    [`${DIR}/ma/main.js`]: "A",
    [`${DIR}/ma/styles.css`]: ".x{}",
    [`${DIR}/mc/manifest.json`]: manifest("mc"),
    [`${DIR}/mc/main.js`]: "C",
  });
  s.modules.set("A", { onload: (api: { ui: { registerCommand(c: object): void } }) => api.ui.registerCommand({ id: "hi", label: "Hi", run() {} }) });
  const rt = createModRuntime(s.deps);
  await rt.reload();
  assert.deepEqual(rt.list().map((r) => [r.id, r.state]), [["ma", "running"], ["mc", "off"]]);
  assert.deepEqual(s.events, ["css+ma", "+ma:hi"]);
});

test("reload stops every mod first, removing what it registered", async () => {
  const s = setup({ [`${DIR}/ma/manifest.json`]: manifest("ma"), [`${DIR}/ma/main.js`]: "A" });
  s.modules.set("A", { onload: (api: { ui: { registerCommand(c: object): void } }) => api.ui.registerCommand({ id: "hi", label: "Hi", run() {} }) });
  const rt = createModRuntime(s.deps);
  await rt.reload();
  s.switches.enabled = [];
  await rt.reload();
  assert.deepEqual(s.events, ["+ma:hi", "-ma:hi"]);
  assert.equal(rt.list()[0]!.state, "off");
});

test("a bad manifest, a bundle that does not parse, and a throwing onload are each an error row", async () => {
  const s = setup({
    [`${DIR}/ma/manifest.json`]: "{",
    [`${DIR}/mb/manifest.json`]: manifest("mb"),
    [`${DIR}/mb/main.js`]: "B",
    [`${DIR}/md/manifest.json`]: manifest("md"),
    [`${DIR}/md/main.js`]: "D",
  }, { allowCommunityMods: true, enabled: ["ma", "mb", "md"] });
  s.modules.set("D", { onload() { throw new Error("boom"); } });
  const rt = createModRuntime(s.deps);
  await rt.reload();
  const rows = Object.fromEntries(rt.list().map((r) => [r.id, r]));
  assert.equal(rows.ma!.state, "error");
  assert.match(rows.ma!.errors[0]!, /not valid JSON/);
  assert.equal(rows.mb!.state, "error");
  assert.match(rows.mb!.errors[0]!, /SyntaxError/);
  assert.equal(rows.md!.state, "error");
  assert.deepEqual(rows.md!.errors, ["boom"]);
});

test("a missing entry file is an error row", async () => {
  const s = setup({ [`${DIR}/ma/manifest.json`]: manifest("ma") });
  const rt = createModRuntime(s.deps);
  await rt.reload();
  assert.deepEqual(rt.list()[0]!.errors, ["main.js is missing"]);
});

test("an error a running mod reports shows on its row and notifies listeners", async () => {
  const s = setup({ [`${DIR}/ma/manifest.json`]: manifest("ma"), [`${DIR}/ma/main.js`]: "A" });
  let report!: (e: unknown) => void;
  s.deps.host = (_m, r) => {
    report = r;
    return {} as ModHost;
  };
  s.modules.set("A", { onload() {} });
  const rt = createModRuntime(s.deps);
  let heard = 0;
  rt.subscribe(() => heard++);
  await rt.reload();
  const before = heard;
  report(new Error("click failed"));
  assert.equal(rt.list()[0]!.state, "running");
  assert.deepEqual(rt.list()[0]!.errors, ["click failed"]);
  assert.ok(heard > before);
});

test("no workspace open: nothing listed, nothing started", async () => {
  const s = setup({});
  s.deps.files = () => null;
  const rt = createModRuntime(s.deps);
  await rt.reload();
  assert.deepEqual(rt.list(), []);
});
