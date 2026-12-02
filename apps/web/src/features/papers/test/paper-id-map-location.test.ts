import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore } from "@/lib/rust-core";
import { idMapPath, readLegacyIdMap, rememberLegacyIds } from "../infrastructure/paper-id-map";
import { remapToLegacyPaperIds } from "../../editor-workspace/ui/workspace-screen-support";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";
const OLD = `${ROOT}/.weaveforge/paper-id-map.json`;
const NEW = `${ROOT}/.weaveforge/local/id-map.json`;
const MAP_TEXT = `${JSON.stringify({ "p-1": `${ROOT}/papers/alpha.paper.md` }, null, 2)}\n`;

test("id map: the map is kept under local/, and the old committed file moves there", async () => {
  const fs = new MemoryWorkspaceFs();
  assert.equal(idMapPath(ROOT), NEW);
  await fs.writeFile(OLD, MAP_TEXT);
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), { "p-1": `${ROOT}/papers/alpha.paper.md` });
  assert.equal(await fs.readText(NEW), MAP_TEXT, "new file has the same content");
  assert.ok(!(await fs.stat(OLD)), "old committed file is gone");
});

test("id map: no old and no new file gives an empty map and writes nothing", async () => {
  const fs = new MemoryWorkspaceFs();
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), {});
  assert.ok(!(await fs.stat(NEW)));
  assert.ok(!(await fs.stat(OLD)));
});

test("id map: a saved tab holding a legacy uuid is remapped to the path", () => {
  const core = readyCore();
  const path = `${ROOT}/papers/alpha.paper.md`;
  rememberLegacyIds({ "p-1": path });
  const layout = core.openTab(core.emptyLayout(), { kind: "paper", id: "p-1" });
  const next = remapToLegacyPaperIds(layout);
  const tabs = core.leaves(next.root).flatMap((leaf) => leaf.tabs.map((tab) => `${tab.kind}:${tab.id}`));
  assert.deepEqual(tabs, [`paper:${path}`]);
});
