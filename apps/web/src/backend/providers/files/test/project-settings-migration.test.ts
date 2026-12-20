import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { MemorySettings } from "./memory-settings";
import { FileProjectSettings } from "../project-settings";
import { migrateProjectSettings } from "../migrate-project-settings";
import { migratedOnOpen, oncePerOpen } from "../project-settings-migration";

const fileOf = (project: string) => `${project}/.weaveforge/settings.json`;

async function setup(workspace: Record<string, unknown>, ...projects: string[]) {
  const fs = new MemoryWorkspaceFs();
  for (const project of projects) await fs.mkdirp(project);
  const settings = new MemorySettings();
  settings.doc = structuredClone(workspace);
  return { fs, settings, projects: new FileProjectSettings(fs) };
}

async function projectFile(fs: MemoryWorkspaceFs, project: string): Promise<unknown> {
  return (await fs.stat(fileOf(project))) ? JSON.parse(await fs.readText(fileOf(project))) : undefined;
}

/** A 0.9.14 workspace settings file: every per-project key keyed by project in the workspace. */
const OLD = {
  appearance: { theme: "crt" },
  dashboard: { A: { widgets: ["a"] }, B: { widgets: ["b"] } },
  graph: { A: { zoom: 2 } },
  integrations: {
    sync: { A: { github: { provider: "github", enabled: true, branch: "main" } } },
    zoteroCollection: { B: "ZKEY" },
  },
  paperFields: {
    f1: { projectId: "A", name: "Method", kind: "text", options: [], sortOrder: 0 },
    f2: { projectId: "B", name: "Year", kind: "number", options: [], sortOrder: 1 },
  },
  citationAlerts: { "A/papers/x.paper.md": { last: 3 }, "uuid-1": { last: 5 } },
  quotationTypes: { "B/papers/y.paper.md": { K: { type: "direct" } }, "uuid-2": { L: { type: "summary" } } },
};

test("each project's keys move into its own settings file and leave the workspace file", async () => {
  const { fs, settings, projects } = await setup(OLD, "A", "B");
  await migrateProjectSettings(settings, projects, "A");
  assert.deepEqual(await projectFile(fs, "A"), {
    dashboard: { widgets: ["a"] },
    graph: { zoom: 2 },
    sync: { github: { provider: "github", enabled: true, branch: "main" } },
    paperFields: { f1: { name: "Method", kind: "text", options: [], sortOrder: 0 } },
    citationAlerts: { "papers/x.paper.md": { last: 3 }, "uuid-1": { last: 5 } },
    quotationTypes: { "uuid-2": { L: { type: "summary" } } },
  });
  assert.deepEqual(await projectFile(fs, "B"), {
    dashboard: { widgets: ["b"] },
    zoteroCollection: "ZKEY",
    paperFields: { f2: { name: "Year", kind: "number", options: [], sortOrder: 1 } },
    quotationTypes: { "papers/y.paper.md": { K: { type: "direct" } } },
  });
  assert.deepEqual(settings.doc, { appearance: { theme: "crt" } });
});

test("a project's own file wins over an old workspace value", async () => {
  const { fs, settings, projects } = await setup(OLD, "A", "B");
  await fs.writeFile(fileOf("A"), JSON.stringify({ graph: { zoom: 9 }, citationAlerts: { "papers/x.paper.md": { last: 7 } } }));
  await migrateProjectSettings(settings, projects, "A");
  const a = (await projectFile(fs, "A")) as Record<string, unknown>;
  assert.deepEqual(a.graph, { zoom: 9 });
  assert.deepEqual(a.citationAlerts, { "papers/x.paper.md": { last: 7 }, "uuid-1": { last: 5 } });
});

test("running it twice gives the same files", async () => {
  const { fs, settings, projects } = await setup(OLD, "A", "B");
  await migrateProjectSettings(settings, projects, "A");
  const once = [await projectFile(fs, "A"), await projectFile(fs, "B"), structuredClone(settings.doc)];
  await migrateProjectSettings(settings, projects, "A");
  assert.deepEqual([await projectFile(fs, "A"), await projectFile(fs, "B"), settings.doc], once);
});

test("keys of a project whose folder is gone are dropped, never written into a new folder", async () => {
  const { fs, settings, projects } = await setup(OLD, "A");
  await migrateProjectSettings(settings, projects, "A");
  assert.equal(await fs.stat("B"), null);
  assert.deepEqual(settings.doc, { appearance: { theme: "crt" } });
  const a = (await projectFile(fs, "A")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(a.paperFields as object), ["f1"]);
});

test("a field definition with no project is dropped", async () => {
  const { fs, settings, projects } = await setup({ paperFields: { f0: { name: "Loose", kind: "text", options: [], sortOrder: 0 } } }, "A");
  await migrateProjectSettings(settings, projects, "A");
  assert.deepEqual(settings.doc, {});
  assert.equal(await projectFile(fs, "A"), undefined);
});

test("with no project open, bare-id rows wait in the workspace file for the first open project", async () => {
  const { fs, settings, projects } = await setup(OLD, "A", "B");
  await migrateProjectSettings(settings, projects, "");
  assert.deepEqual(settings.doc, {
    appearance: { theme: "crt" },
    citationAlerts: { "uuid-1": { last: 5 } },
    quotationTypes: { "uuid-2": { L: { type: "summary" } } },
  });
  await migrateProjectSettings(settings, projects, "B");
  assert.deepEqual(settings.doc, { appearance: { theme: "crt" } });
  const b = (await projectFile(fs, "B")) as Record<string, unknown>;
  assert.deepEqual(b.citationAlerts, { "uuid-1": { last: 5 } });
});

test("the wrapped settings migrate once per open project before the first read", async () => {
  const { settings, projects } = await setup(OLD, "A", "B");
  let open = "A";
  let runs = 0;
  const counted = { ...settings, get: settings.get.bind(settings), set: (k: readonly string[], v: unknown) => { runs++; settings.set(k, v); } };
  const wrapped = migratedOnOpen(projects, counted, () => open);
  assert.deepEqual(await wrapped.get("A", ["graph"]), { zoom: 2 });
  const afterFirst = runs;
  await wrapped.get("B", ["dashboard"]);
  assert.equal(runs, afterFirst, "the same open project does not run it again");
  open = "B";
  await wrapped.set("B", ["graph"], { zoom: 1 });
  assert.deepEqual(await wrapped.get("B", ["graph"]), { zoom: 1 });
});

test("another per-project move rides on the first read of each open project", async () => {
  const { settings, projects } = await setup(OLD, "A", "B");
  let open = "A";
  const moved: string[] = [];
  const move = oncePerOpen(() => open, async (project) => void moved.push(project), "move failed");
  const wrapped = migratedOnOpen(projects, settings, () => open, move);
  await wrapped.get("A", ["graph"]);
  await wrapped.set("A", ["graph"], { zoom: 3 });
  open = "B";
  await wrapped.get("B", ["graph"]);
  assert.deepEqual(moved, ["A", "B"]);
});
