import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { NoActiveProjectError } from "../active-project-folder";
import { FileProjectSettings, paperIdOf, paperSlot } from "../project-settings";

const fileOf = (project: string) => `${project}/.weaveforge/settings.json`;

async function withProject(...projects: string[]): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  for (const project of projects) await fs.mkdirp(project);
  return fs;
}

describe("FileProjectSettings", () => {
  it("writes into the project's own settings file and reads it back", async () => {
    const fs = await withProject("A");
    const settings = new FileProjectSettings(fs);
    await settings.set("A", ["graph"], { zoom: 2 });
    assert.deepEqual(await settings.get("A", ["graph"]), { zoom: 2 });
    assert.deepEqual(JSON.parse(await fs.readText(fileOf("A"))), { graph: { zoom: 2 } });
  });

  it("keeps two projects apart", async () => {
    const fs = await withProject("A", "B");
    const settings = new FileProjectSettings(fs);
    await settings.set("A", ["dashboard"], ["a"]);
    await settings.set("B", ["dashboard"], ["b"]);
    assert.deepEqual(await settings.get("A", ["dashboard"]), ["a"]);
    assert.deepEqual(await settings.get("B", ["dashboard"]), ["b"]);
  });

  it("never brings back a deleted project's folder", async () => {
    const fs = new MemoryWorkspaceFs();
    const settings = new FileProjectSettings(fs);
    await settings.set("Gone", ["graph"], { zoom: 2 });
    assert.equal(await fs.stat("Gone"), null);
    assert.equal(await settings.get("Gone", ["graph"]), undefined);
  });

  it("does nothing without a project, or for a path that is not a project", async () => {
    const fs = await withProject("A");
    const settings = new FileProjectSettings(fs);
    await settings.set("", ["graph"], 1);
    await settings.set("A/papers", ["graph"], 1);
    assert.equal(await settings.get("", ["graph"]), undefined);
    assert.equal(await fs.stat(".weaveforge/settings.json"), null);
    assert.equal(await fs.stat("A/papers/.weaveforge/settings.json"), null);
  });

  it("follows an outside rename: the settings go with the folder", async () => {
    const fs = await withProject("Old");
    const settings = new FileProjectSettings(fs);
    await settings.set("Old", ["graph"], { zoom: 3 });
    // The memory fs renames files only: move the folder's one file, then drop the empty folder.
    await fs.rename(fileOf("Old"), fileOf("New"));
    await fs.remove("Old", { recursive: true });
    assert.deepEqual(await settings.get("New", ["graph"]), { zoom: 3 });
    assert.equal(await settings.get("Old", ["graph"]), undefined);
  });

  it("starts a same-name new project from nothing after an outside delete", async () => {
    const fs = await withProject("A");
    const settings = new FileProjectSettings(fs);
    await settings.set("A", ["graph"], { zoom: 3 });
    await fs.remove(fileOf("A"));
    assert.equal(await settings.get("A", ["graph"]), undefined);
  });

  it("reads an outside edit, never a stale copy", async () => {
    const fs = await withProject("A");
    const settings = new FileProjectSettings(fs);
    await settings.set("A", ["graph"], { zoom: 1 });
    await fs.writeFile(fileOf("A"), JSON.stringify({ graph: { zoom: 9 } }));
    assert.deepEqual(await settings.get("A", ["graph"]), { zoom: 9 });
  });

  it("keeps every one of many writes made at once", async () => {
    const fs = await withProject("A");
    const settings = new FileProjectSettings(fs);
    await Promise.all(Array.from({ length: 8 }, (_, i) => settings.set("A", ["paperFields", `f${i}`], { i })));
    const fields = (await settings.get("A", ["paperFields"])) as Record<string, unknown>;
    assert.equal(Object.keys(fields).length, 8);
  });

  it("drops a key set to undefined", async () => {
    const fs = await withProject("A");
    const settings = new FileProjectSettings(fs);
    await settings.set("A", ["citationAlerts", "papers/x.paper.md"], { on: true });
    await settings.set("A", ["citationAlerts", "papers/x.paper.md"], undefined);
    assert.equal(await settings.get("A", ["citationAlerts", "papers/x.paper.md"]), undefined);
  });
});

describe("paperSlot / paperIdOf", () => {
  it("puts a path id in its own project under its path there", () => {
    assert.deepEqual(paperSlot("B/papers/x.paper.md", "A"), { project: "B", key: "papers/x.paper.md" });
    assert.equal(paperIdOf("B", "papers/x.paper.md"), "B/papers/x.paper.md");
  });

  it("puts a bare id in the open project", () => {
    assert.deepEqual(paperSlot("uuid-1", () => "A"), { project: "A", key: "uuid-1" });
    assert.equal(paperIdOf("A", "uuid-1"), "uuid-1");
  });

  it("gives no project when none is open", () => {
    const none = () => {
      throw new NoActiveProjectError();
    };
    assert.deepEqual(paperSlot("uuid-1", none), { project: "", key: "uuid-1" });
  });
});
