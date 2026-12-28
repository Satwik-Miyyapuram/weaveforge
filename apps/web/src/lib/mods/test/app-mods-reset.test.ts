import assert from "node:assert/strict";
import test from "node:test";
import type { ModFiles } from "@weaveforge/mod-api";

import { clearSessionCaches } from "@/lib/cache/parts";
import { appModRuntime } from "@/lib/mods/app-mods";
import { createAppModHost } from "@/lib/mods/host";
import { createModRuntime } from "@/lib/mods/runtime";

test("ModRuntime.reset stops running mods, clears rows, and notifies subscribers", async () => {
  let stopped = 0;
  let notified = 0;
  const manifest = JSON.stringify({
    id: "demo",
    name: "Demo",
    version: "1.0.0",
    minAppVersion: "0.9.0",
    platforms: ["web"],
    entry: "main.js",
    permissions: [],
  });
  const files: ModFiles = {
    listDirs: async () => ["demo"],
    readText: async (path) => {
      if (path.endsWith("manifest.json")) return manifest;
      if (path.endsWith("main.js")) return "export default {}";
      return null;
    },
  };
  const runtime = createModRuntime({
    files: () => files,
    appVersion: "1.0.0",
    platform: "web",
    switches: () => ({ allowCommunityMods: true, enabled: ["demo"] }),
    host: () =>
      createAppModHost({
        callTool: async () => ({}),
        getSetting: () => undefined,
        setSetting: () => {},
        reportError: () => {},
      }),
    importCode: async () => ({
      onload() {},
      onunload() {
        stopped += 1;
      },
    }),
    addStyle: () => () => {},
  });

  await runtime.reload();
  assert.equal(runtime.list().length, 1);
  assert.equal(runtime.list()[0]?.state, "running");

  const unsub = runtime.subscribe(() => {
    notified += 1;
  });
  runtime.reset();
  unsub();

  assert.equal(stopped, 1, "running mod was stopped");
  assert.deepEqual(runtime.list(), [], "rows were cleared");
  assert.equal(notified, 1, "subscribers were notified");
});

test("appModRuntime keeps the same singleton instance across session resets", () => {
  const before = appModRuntime();
  let notified = 0;
  const unsub = before.subscribe(() => {
    notified += 1;
  });
  clearSessionCaches();
  unsub();

  const after = appModRuntime();
  assert.equal(after, before, "session reset does not replace the singleton ModRuntime");
  assert.deepEqual(after.list(), []);
  assert.equal(notified, 1, "session reset notifies existing subscribers");
});
