import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";
import { idMapPath } from "@/features/papers/infrastructure/paper-id-map";
import { readJsonRows } from "@/lib/json-rows-file";
import { FileLibraryPinRepository, libraryPinsPath, migrateLibraryPins } from "../file-library-pin-repo";
import { itemIdMapPath } from "../item-id-strip";

before(loadTestCore);

const ROOT = "thesis";
const LEGACY_PINS = ".weaveforge/library-pins.json";
const A = `${ROOT}/papers/a.paper.md`;
const B = `${ROOT}/papers/b.paper.md`;

async function setup() {
  const fs = new MemoryWorkspaceFs();
  const core = typedCore();
  await fs.writeFile(A, core.writePaperRow(null, { id: "a", title: "A" }) + "Body.\n");
  await fs.writeFile(B, core.writePaperRow(null, { id: "b", title: "B" }));
  const papers = new FilePaperRepository(fs, ROOT);
  return { fs, papers, pins: new FileLibraryPinRepository(papers, fs, ROOT) };
}

test("pin writes pinned: true into the paper and isPinned sees it", async () => {
  const { fs, pins } = await setup();
  await pins.pin({ resourceType: "paper", resourceId: "a", ownerId: "me" });
  assert.equal(await pins.isPinned("paper", "a"), true);
  assert.match(await fs.readText(A), /^pinned: true$/m);
});

test("unpin clears the flag and removes the key from the file", async () => {
  const { fs, pins } = await setup();
  await pins.pin({ resourceType: "paper", resourceId: "a", ownerId: "me" });
  await pins.unpin("paper", "a");
  assert.equal(await pins.isPinned("paper", "a"), false);
  assert.doesNotMatch(await fs.readText(A), /pinned/);
});

test("listForProject lists only the pinned papers, as LibraryPin rows", async () => {
  const { pins } = await setup();
  await pins.pin({ resourceType: "paper", resourceId: "b", ownerId: "me" });
  const listed = await pins.listForProject();
  // Files store no owner or timestamp, so only the pinned target is compared.
  assert.deepEqual(listed.map((p) => [p.resourceType, p.resourceId]), [["paper", "b"]]);
});

test("a pin survives renaming the paper file", async () => {
  const { fs, pins } = await setup();
  await pins.pin({ resourceType: "paper", resourceId: "a", ownerId: "me" });
  await fs.rename(A, `${ROOT}/papers/renamed.paper.md`);
  assert.deepEqual((await pins.listForProject()).map((p) => p.resourceId), ["a"]);
});

test("pin and unpin keep an unknown property in the paper", async () => {
  const { fs, pins } = await setup();
  const text = (await fs.readText(A)).replace("weaveforge-type: paper\n", "weaveforge-type: paper\nmy-note: keep\n");
  await fs.writeFile(A, text);
  await pins.pin({ resourceType: "paper", resourceId: "a", ownerId: "me" });
  await pins.unpin("paper", "a");
  assert.match(await fs.readText(A), /^my-note: keep$/m);
});

test("a pin that is not a paper in this folder is a row of the project's library-pins.json", async () => {
  const { fs, pins } = await setup();
  await pins.pin({ resourceType: "experiment", resourceId: "e1", ownerId: "me", id: "p1", createdAt: "2026-01-01" });
  await pins.pin({ resourceType: "paper", resourceId: "elsewhere", ownerId: "them" });
  await pins.pin({ resourceType: "experiment", resourceId: "e1", ownerId: "me" });
  assert.deepEqual(
    (await pins.listForProject()).map((p) => [p.resourceType, p.resourceId, p.ownerId]),
    [["experiment", "e1", "me"], ["paper", "elsewhere", "them"]],
  );
  assert.match(await fs.readText(libraryPinsPath(ROOT)), /"p1"[^}]*"2026-01-01"|"2026-01-01"[^}]*"p1"/);
  await pins.unpin("experiment", "e1");
  await pins.unpin("paper", "elsewhere");
  assert.deepEqual(await pins.listForProject(), []);
});

test("pins live in the open project's folder; the 0.9.14 workspace file moves in once", async () => {
  const { fs, papers } = await setup();
  await fs.writeFile(itemIdMapPath(ROOT), JSON.stringify({ e1: `${ROOT}/experiments/e.experiment.md`, n1: `${ROOT}/notes/n.note.md` }));
  await fs.writeFile(LEGACY_PINS, JSON.stringify([
    { id: "p1", resourceType: "experiment", resourceId: "e1", ownerId: "me", createdAt: "2026-01-01" },
    { id: "p2", resourceType: "note", resourceId: "n1", ownerId: "me", createdAt: "2026-01-02" },
  ]));
  await fs.writeFile(libraryPinsPath(ROOT), JSON.stringify([
    { id: "mine", resourceType: "note", resourceId: "n1", ownerId: "me", createdAt: "2026-02-01" },
  ]));
  const pins = new FileLibraryPinRepository(papers, fs, ROOT, () => migrateLibraryPins(fs, ROOT));
  assert.deepEqual((await pins.listForProject()).map((p) => p.id), ["mine", "p1"]);
  assert.equal(await fs.stat(LEGACY_PINS), null);
  await migrateLibraryPins(fs, ROOT);
  assert.deepEqual((await pins.listForProject()).map((p) => p.id), ["mine", "p1"]);
});

test("a 0.9.14 workspace pin moves only into the project it belongs to, not the first one opened", async () => {
  const fs = new MemoryWorkspaceFs();
  // Project A knows old paper id pa; project B knows old item id eb and old paper id pb; xb is already a path in B.
  await fs.writeFile(idMapPath("a"), JSON.stringify({ pa: "a/papers/pa.paper.md" }));
  await fs.writeFile(itemIdMapPath("b"), JSON.stringify({ eb: "b/experiments/eb.experiment.md" }));
  await fs.writeFile(idMapPath("b"), JSON.stringify({ pb: "b/papers/pb.paper.md" }));
  await fs.writeFile(LEGACY_PINS, JSON.stringify([
    { id: "1", resourceType: "paper", resourceId: "pa" },
    { id: "2", resourceType: "experiment", resourceId: "eb" },
    { id: "3", resourceType: "paper", resourceId: "pb" },
    { id: "4", resourceType: "milestone", resourceId: "b/milestones/xb.milestone.md" },
    { id: "5", resourceType: "milestone", resourceId: "nowhere" },
  ]));
  const idsIn = async (project: string) => (await readJsonRows(fs, libraryPinsPath(project))).rows.map((row) => row.id);
  const legacyIds = async () => (await readJsonRows(fs, LEGACY_PINS)).rows.map((row) => row.id);

  await migrateLibraryPins(fs, "a");
  assert.deepEqual(await idsIn("a"), ["1"]);
  assert.deepEqual(await idsIn("b"), []);
  assert.deepEqual(await legacyIds(), ["2", "3", "4", "5"]);

  await migrateLibraryPins(fs, "b");
  assert.deepEqual(await idsIn("b"), ["2", "3", "4"]);
  assert.deepEqual(await idsIn("a"), ["1"]);
  // A pin no project claims waits; the file goes only once every pin found its project.
  assert.deepEqual(await legacyIds(), ["5"]);
  await fs.writeFile(itemIdMapPath("c"), JSON.stringify({ nowhere: "c/milestones/m.milestone.md" }));
  await migrateLibraryPins(fs, "c");
  assert.deepEqual(await idsIn("c"), ["5"]);
  assert.equal(await fs.stat(LEGACY_PINS), null);
});

test("old ids are read through `idsFs`, so the wiring can wait for the id strips to write their maps", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(LEGACY_PINS, JSON.stringify([{ id: "1", resourceType: "experiment", resourceId: "e1" }]));
  const idsFs = new MemoryWorkspaceFs();
  await idsFs.writeFile(itemIdMapPath("a"), JSON.stringify({ e1: "a/experiments/e1.experiment.md" }));
  await migrateLibraryPins(fs, "a", idsFs);
  assert.deepEqual((await readJsonRows(fs, libraryPinsPath("a"))).rows.map((row) => row.id), ["1"]);
});

test("with no project open the old workspace pins wait and nothing new can be pinned", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(LEGACY_PINS, JSON.stringify([{ id: "p1", resourceType: "experiment", resourceId: "e1" }]));
  await migrateLibraryPins(fs, "");
  const papers = { listPinnedIds: async () => [], setPinned: async () => false };
  const pins = new FileLibraryPinRepository(papers, fs, "");
  assert.deepEqual(await pins.listForProject(), []);
  await assert.rejects(pins.pin({ resourceType: "experiment", resourceId: "e2", ownerId: "me" }), /Open a project/);
  await pins.unpin("experiment", "e1");
  assert.ok(await fs.stat(LEGACY_PINS));
});

test("each project keeps its own pins", async () => {
  const { fs, papers } = await setup();
  await fs.mkdirp("other");
  await new FileLibraryPinRepository(papers, fs, ROOT).pin({ resourceType: "experiment", resourceId: "e1", ownerId: "me" });
  const other = new FileLibraryPinRepository({ listPinnedIds: async () => [], setPinned: async () => false }, fs, "other");
  assert.deepEqual(await other.listForProject(), []);
});
