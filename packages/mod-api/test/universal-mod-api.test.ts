import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSafeWorkspacePath,
  checkManifest,
  createModApi,
  describePermission,
  hasPermission,
  type ModHost,
  type ModManifest,
} from "../src/index.js";

function baseManifest(permissions: ModManifest["permissions"]): ModManifest {
  return {
    id: "universal-test",
    name: "Universal Test",
    version: "1.0.0",
    minAppVersion: "1.0.1",
    permissions,
    platforms: ["desktop", "web"],
    entry: "main.js",
  };
}

function stubHost(overrides: Partial<ModHost> = {}): ModHost {
  const noop = () => () => {};
  return {
    callTool: async () => null,
    getSetting: () => undefined,
    setSetting: () => {},
    reportError: () => {},
    registerCommand: noop,
    registerContextMenu: noop,
    registerToolbarButton: noop,
    registerHomeCard: noop,
    registerSidePanel: noop,
    registerPage: noop,
    registerView: noop,
    registerImporter: noop,
    registerExporter: noop,
    registerCodeBlock: noop,
    ...overrides,
  };
}

test("permission aliases and descriptions cover all 6 capability families", () => {
  assert.equal(hasPermission(["workspace:read"], "files:read"), true);
  assert.equal(hasPermission(["files:read"], "workspace:read"), true);
  assert.equal(hasPermission(["workspace:write"], "files:write"), true);
  assert.equal(hasPermission(["files:write"], "workspace:write"), true);
  assert.equal(hasPermission(["network:API.OpenAlex.org"], "network:api.openalex.org"), true);
  assert.equal(hasPermission(["workspace:read"], "workspace:write"), false);

  assert.equal(describePermission("workspace:read").label, "Read workspace");
  assert.equal(describePermission("workspace:write").label, "Edit workspace");
  assert.equal(describePermission("ui:theme").label, "Register themes");
  assert.equal(describePermission("network:api.openalex.org").risk, "high");
});

test("manifest accepts optional registry metadata and new permissions", () => {
  const res = checkManifest(
    {
      ...baseManifest(["workspace:read", "workspace:write", "ui:theme", "network:api.openalex.org"]),
      homepage: "https://mods.weaveforge.org/universal-test",
      repository: "author/universal-test",
      license: "MIT",
      categories: ["Papers", "Productivity"],
      screenshots: ["screen1.png"],
    },
    "universal-test",
  );
  assert.equal(res.ok, true);
});

test("assertSafeWorkspacePath blocks traversal, absolute paths, and .weaveforge/local secrets", () => {
  assert.equal(assertSafeWorkspacePath("notes/intro.md"), "notes/intro.md");
  assert.equal(assertSafeWorkspacePath("./papers\\a.md"), "papers/a.md");
  assert.throws(() => assertSafeWorkspacePath("../outside.md"), /climb outside/);
  assert.throws(() => assertSafeWorkspacePath("/etc/passwd"), /relative/);
  assert.throws(() => assertSafeWorkspacePath("C:\\secret.txt"), /relative/);
  assert.throws(() => assertSafeWorkspacePath(".weaveforge/local/share-keys.json"), /restricted/);
  assert.throws(() => assertSafeWorkspacePath("project/.weaveforge/local/token"), /restricted/);
});

test("direct domain APIs enforce workspace:read and workspace:write permissions", async () => {
  let addedPaper: unknown = null;
  let createdLog: unknown = null;
  const host = stubHost({
    papers: {
      list: async () => [{ id: "p1" }],
      get: async () => null,
      add: async (input) => {
        addedPaper = input;
        return { id: "p2" };
      },
      importRef: async () => ({}),
      update: async () => ({}),
      remove: async () => {},
      hasPdf: async () => false,
      attachPdf: async () => {},
      getAnnotations: async () => [],
      addAnnotation: async () => ({}),
    },
    logbook: {
      list: async () => [],
      get: async () => null,
      create: async (input) => {
        createdLog = input;
        return { id: "l1" };
      },
      update: async () => ({}),
      remove: async () => {},
    },
  });

  const readOnly = createModApi(baseManifest(["workspace:read"]), host).api;
  assert.deepEqual(await readOnly.papers.list(), [{ id: "p1" }]);
  await assert.rejects(() => readOnly.papers.add({ title: "Nope" }), /workspace:write/);
  await assert.rejects(() => readOnly.logbook.create({ body: "Nope" }), /workspace:write/);

  const readWrite = createModApi(baseManifest(["workspace:read", "workspace:write"]), host).api;
  await readWrite.papers.add({ title: "Attention" });
  await readWrite.logbook.create({ body: "Finished run" });
  assert.deepEqual(addedPaper, { title: "Attention" });
  assert.deepEqual(createdLog, { body: "Finished run" });
});

test("themes, network fetch, events, and UI slots enforce permissions and dispose cleanly", async () => {
  const disposed: string[] = [];
  const fetched: string[] = [];
  const host = stubHost({
    registerTheme: (t) => {
      disposed.push(`theme:${t.id}:on`);
      return () => disposed.push(`theme:${t.id}:off`);
    },
    registerDetailSection: (s) => {
      disposed.push(`detail:${s.id}:on`);
      return () => disposed.push(`detail:${s.id}:off`);
    },
    registerPaletteProvider: (p) => {
      disposed.push(`palette:${p.id}:on`);
      return () => disposed.push(`palette:${p.id}:off`);
    },
    registerStatusBarItem: (i) => {
      disposed.push(`status:${i.id}:on`);
      return () => disposed.push(`status:${i.id}:off`);
    },
    onEvent: (ev) => {
      disposed.push(`event:${ev}:on`);
      return () => disposed.push(`event:${ev}:off`);
    },
    networkFetch: async (url) => {
      fetched.push(url);
      return new Response("ok", { status: 200 });
    },
  });

  const noTheme = createModApi(baseManifest([]), host).api;
  assert.throws(() => noTheme.themes.register({ id: "t", label: "T", config: {} }), /ui:theme/);
  await assert.rejects(() => noTheme.network.fetch("https://api.openalex.org/works"), /network:api.openalex.org/);

  const { api, disposeAll } = createModApi(
    baseManifest(["ui:theme", "network:api.openalex.org"]),
    host,
  );
  api.themes.register({ id: "ocean", label: "Ocean", config: {} });
  api.ui.registerDetailSection({ id: "meta", screen: "paper", label: "Meta", mount: () => {} });
  api.ui.registerPaletteProvider({ id: "lookup", search: () => [] });
  api.ui.registerStatusBarItem({ id: "timer", mount: () => {} });
  api.events.on("paper:created", () => {});

  const res = await api.network.fetch("https://api.openalex.org/works?search=vae");
  assert.equal(res.status, 200);
  assert.deepEqual(fetched, ["https://api.openalex.org/works?search=vae"]);
  await assert.rejects(() => api.network.fetch("https://evil.example.com/"), /network:evil.example.com/);

  disposeAll();
  assert.ok(disposed.includes("theme:universal-test:ocean:off"));
  assert.ok(disposed.includes("detail:universal-test:meta:off"));
  assert.ok(disposed.includes("palette:universal-test:lookup:off"));
  assert.ok(disposed.includes("status:universal-test:timer:off"));
  assert.ok(disposed.includes("event:paper:created:off"));
});
