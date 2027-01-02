import { test } from "node:test";
import assert from "node:assert/strict";
import { assertSafeWorkspacePath, createModApi, type ModHost } from "../src/create-api.js";
import type { ModManifest } from "../src/manifest.js";

const manifest: ModManifest = {
  id: "mod-a",
  name: "Mod A",
  version: "1.0.0",
  minAppVersion: "0.9.14",
  permissions: ["files:read"],
  platforms: ["desktop"],
  entry: "main.js",
};

function fakeHost() {
  const live = new Map<string, unknown>();
  const settings = new Map<string, unknown>();
  const errors: string[] = [];
  const calls: string[] = [];
  const add = (kind: string) => (c: { id?: string; extension?: string; language?: string }) => {
    const key = `${kind}/${c.id ?? c.extension ?? c.language}`;
    if (live.has(key)) throw new Error(`${key} is taken`);
    live.set(key, c);
    return () => void live.delete(key);
  };
  const host: ModHost = {
    async callTool(name) {
      calls.push(name);
      return { ok: true };
    },
    getSetting: (key) => settings.get(key),
    setSetting: (key, value) => void settings.set(key, value),
    reportError: (modId, error) => void errors.push(`${modId}: ${error instanceof Error ? error.message : String(error)}`),
    registerCommand: add("command"),
    registerContextMenu: add("menu"),
    registerToolbarButton: add("toolbar"),
    registerHomeCard: add("card"),
    registerSidePanel: add("panel"),
    registerPage: add("page"),
    registerView: add("view"),
    registerImporter: add("importer"),
    registerExporter: add("exporter"),
    registerCodeBlock: add("codeblock"),
  };
  return { host, live, settings, errors, calls };
}

test("contributions are keyed under the mod's id; code blocks and views keep their language and extension", () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.ui.registerCommand({ id: "hello", label: "Hello", run() {} });
  api.files.registerView({ extension: ".kanban", label: "Kanban", mount() {} });
  api.markdown.registerCodeBlock({ language: "mermaid", render() {} });
  assert.deepEqual([...h.live.keys()].sort(), ["codeblock/mermaid", "command/mod-a:hello", "view/.kanban"]);
});

test("disposeAll removes everything the mod added, even what it never disposed itself", () => {
  const h = fakeHost();
  const { api, disposeAll } = createModApi(manifest, h.host);
  const off = api.ui.registerCommand({ id: "one", label: "One", run() {} });
  api.ui.registerHomeCard({ id: "card", label: "Card", mount() {} });
  api.ui.registerPage({ id: "page", label: "Page", mount() {} });
  off();
  assert.equal(h.live.size, 2);
  disposeAll();
  assert.equal(h.live.size, 0);
});

test("a tool call needs the permission the tool asks for", async () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  assert.deepEqual(await api.tools.call("get_source_excerpt", { id: "x" }), { ok: true });
  await assert.rejects(api.tools.call("suggest_create_vault_note", {}), /Mod A needs the files:write permission/);
  assert.deepEqual(h.calls, ["get_source_excerpt"]);
});

test("settings are the mod's own, namespaced under its id", () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.settings.set("color", "red");
  assert.equal(api.settings.get("color"), "red");
  assert.deepEqual([...h.settings.keys()], ["mods.mod-a.color"]);
});

test("a command or mount that throws is reported, not thrown into the app", () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.ui.registerCommand({
    id: "boom",
    label: "Boom",
    run() {
      throw new Error("bad");
    },
  });
  api.ui.registerHomeCard({
    id: "card",
    label: "Card",
    mount() {
      throw new Error("worse");
    },
  });
  const command = h.live.get("command/mod-a:boom") as { run: () => void };
  const card = h.live.get("card/mod-a:card") as { mount: (el: unknown) => unknown };
  assert.doesNotThrow(() => command.run());
  assert.doesNotThrow(() => card.mount({}));
  assert.deepEqual(h.errors, ["mod-a: bad", "mod-a: worse"]);
});

test("a context menu whose items throw shows no items and is reported", () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.ui.registerContextMenu({
    id: "menu",
    selector: ".note",
    items() {
      throw new Error("nope");
    },
  });
  const menu = h.live.get("menu/mod-a:menu") as { items: (t: unknown) => unknown[] };
  assert.deepEqual(menu.items({}), []);
  assert.deepEqual(h.errors, ["mod-a: nope"]);
});

test("a cleanup a mount returns is wrapped too", () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.ui.registerPage({
    id: "page",
    label: "Page",
    mount: () => () => {
      throw new Error("cleanup");
    },
  });
  const page = h.live.get("page/mod-a:page") as { mount: (el: unknown) => () => void };
  const cleanup = page.mount({});
  assert.doesNotThrow(() => cleanup());
  assert.deepEqual(h.errors, ["mod-a: cleanup"]);
});

test("importer sync throws and rejected promises are reported via host.reportError", async () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.files.registerImporter({
    id: "sync-boom",
    label: "Sync Boom",
    extensions: [".a"],
    import() {
      throw new Error("sync import fail");
    },
  });
  api.files.registerImporter({
    id: "async-boom",
    label: "Async Boom",
    extensions: [".b"],
    async import() {
      throw new Error("async import fail");
    },
  });
  const syncImp = h.live.get("importer/mod-a:sync-boom") as { import: (f: { name: string; text: string }) => Promise<unknown> };
  const asyncImp = h.live.get("importer/mod-a:async-boom") as { import: (f: { name: string; text: string }) => Promise<unknown> };
  await assert.rejects(() => syncImp.import({ name: "x.a", text: "" }), /sync import fail/);
  await assert.rejects(() => asyncImp.import({ name: "x.b", text: "" }), /async import fail/);
  assert.deepEqual(h.errors, ["mod-a: sync import fail", "mod-a: async import fail"]);
});

test("exporter sync throws and rejected promises are reported via host.reportError", async () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.files.registerExporter({
    id: "ok",
    label: "OK",
    extension: ".txt",
    export(note) {
      return note.body;
    },
  });
  api.files.registerExporter({
    id: "sync-boom",
    label: "Sync Boom",
    extension: ".a",
    export() {
      throw new Error("sync export fail");
    },
  });
  api.files.registerExporter({
    id: "async-boom",
    label: "Async Boom",
    extension: ".b",
    async export() {
      throw new Error("async export fail");
    },
  });
  const okExp = h.live.get("exporter/mod-a:ok") as { export: (n: { title: string; body: string }) => string | Promise<string> };
  const syncExp = h.live.get("exporter/mod-a:sync-boom") as { export: (n: { title: string; body: string }) => string | Promise<string> };
  const asyncExp = h.live.get("exporter/mod-a:async-boom") as { export: (n: { title: string; body: string }) => string | Promise<string> };

  assert.equal(okExp.export({ title: "T", body: "hello" }), "hello");
  assert.throws(() => syncExp.export({ title: "T", body: "" }), /sync export fail/);
  await assert.rejects(() => Promise.resolve(asyncExp.export({ title: "T", body: "" })), /async export fail/);
  assert.deepEqual(h.errors, ["mod-a: sync export fail", "mod-a: async export fail"]);
});

test("an async command rejection is reported via host.reportError", async () => {
  const h = fakeHost();
  const { api } = createModApi(manifest, h.host);
  api.ui.registerCommand({
    id: "async-boom",
    label: "Async Boom",
    run: (async () => {
      throw new Error("async command fail");
    }) as unknown as () => void,
  });
  const command = h.live.get("command/mod-a:async-boom") as { run: () => void };
  command.run();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(h.errors, ["mod-a: async command fail"]);
});

test("assertSafeWorkspacePath blocks .weaveforge/local regardless of case", () => {
  assert.throws(() => assertSafeWorkspacePath(".weaveforge/local/tokens.json"), /restricted/);
  assert.throws(() => assertSafeWorkspacePath(".WeaveForge/LOCAL/tokens.json"), /restricted/);
  assert.throws(() => assertSafeWorkspacePath("sub/.WEAVEFORGE/Local/key"), /restricted/);
  assert.equal(assertSafeWorkspacePath("notes/local.md"), "notes/local.md");
});

test("api.network.fetch blocks redirect bypass to unauthorized hosts and strips auth cross-origin", async () => {
  const seen: { url: string; init?: RequestInit }[] = [];
  const netManifest: ModManifest = {
    ...manifest,
    permissions: ["network:allowed.example", "network:cdn.example"],
  };
  const h = fakeHost();
  h.host.networkFetch = async (url, init) => {
    seen.push({ url, init });
    if (url === "https://allowed.example/to-loopback") {
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:27123/mcp" } });
    }
    if (url === "https://allowed.example/to-cdn") {
      return new Response(null, { status: 302, headers: { location: "https://cdn.example/data" } });
    }
    if (url === "https://allowed.example/loop") {
      return new Response(null, { status: 302, headers: { location: "https://allowed.example/loop" } });
    }
    return new Response("ok", { status: 200 });
  };
  const { api } = createModApi(netManifest, h.host);

  await assert.rejects(
    () => api.network.fetch("https://allowed.example/to-loopback"),
    /network:127\.0\.0\.1:27123/,
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.init?.redirect, "manual");

  seen.length = 0;
  const res = await api.network.fetch("https://allowed.example/to-cdn", {
    headers: { Authorization: "Bearer secret", Accept: "application/json" },
  });
  assert.equal(res.status, 200);
  assert.equal(seen.length, 2);
  const hop2Headers = new Headers(seen[1]!.init?.headers);
  assert.equal(hop2Headers.get("authorization"), null);
  assert.equal(hop2Headers.get("accept"), "application/json");

  await assert.rejects(() => api.network.fetch("https://allowed.example/loop"), /Too many redirects/);
});
