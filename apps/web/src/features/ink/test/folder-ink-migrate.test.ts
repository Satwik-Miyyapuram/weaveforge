/**
 * The one-time copy of the old `.ink/<weaveforge-id>/` folder beside its note (FolderInkNotes).
 * Copies only; nothing in the old folder is written, moved or deleted, and a page that is
 * already beside the note is never overwritten.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { FolderInkNotes, type InkFolderReport } from "../infrastructure/parts";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

const ID = "abc123";
const NOTE = "proj/notes/Method.md";
/** Where the code names the pages of `Method.md`: the note's own name, plus `.ink`. */
const STROKES = "proj/notes/Method.ink";
const LEGACY = `.ink/${ID}`;
const RECORD = `.weaveforge/ink-migrated/${ID}`;
const ITEM_MAP = "proj/.weaveforge/local/item-id-map.json";

const noteText = (id: string | null): string =>
  `---\n${id ? `weaveforge-id: ${id}\n` : ""}weaveforge-type: vault_page\ntitle: Method\n---\nbody\n`;

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);

async function folderWith(files: Record<string, string | Uint8Array>): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  for (const [path, data] of Object.entries(files)) {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (dir) await fs.mkdirp(dir);
    await fs.writeFile(path, data);
  }
  return fs;
}

function locator(fs: MemoryWorkspaceFs): { notes: FolderInkNotes; reports: InkFolderReport[] } {
  const reports: InkFolderReport[] = [];
  return { notes: new FolderInkNotes(() => fs, { report: (entry) => reports.push(entry) }), reports };
}

/** Every file under `dir` with its bytes; empty when the folder is absent. */
async function filesUnder(fs: MemoryWorkspaceFs, dir: string): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {};
  if (!(await fs.stat(dir))) return out;
  for await (const entry of fs.walk(dir)) out[entry.path] = [...(await fs.readFile(entry.path))];
  return out;
}

test("a legacy page is copied beside its note under the note's name; the marker is written; the old folder is left intact", async () => {
  const page = typedCore().newInkChunkId();
  const fs = await folderWith({ [NOTE]: noteText(ID), [`${LEGACY}/${page}.inkb`]: bytes(1, 2, 3) });
  const before = await filesUnder(fs, LEGACY);
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE);

  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [1, 2, 3] });
  assert.equal(await fs.readText(RECORD), `${STROKES}\n`, "the record names the folder the pages were copied to");
  assert.deepEqual(await filesUnder(fs, LEGACY), before, "the old folder is untouched");
  assert.deepEqual(
    reports.filter((r) => r.level !== "info"),
    [],
    "a clean copy reports nothing but info",
  );
});

test("re-running the copy is a no-op: no duplicate page, and a page already beside the note is never overwritten", async () => {
  const page = typedCore().newInkChunkId();
  const fs = await folderWith({ [NOTE]: noteText(ID), [`${LEGACY}/${page}.inkb`]: bytes(1, 1) });
  await fs.mkdirp(STROKES);
  await fs.writeFile(`${STROKES}/${page}.inkb`, bytes(9, 9));

  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);
  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [9, 9] }, "the note's own page wins");

  // A second, fresh scan (a new app session) finds the record and copies nothing again.
  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);
  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [9, 9] });
  assert.equal(Object.keys(await filesUnder(fs, STROKES)).length, 1);
});

test("a legacy folder that no note owns is left alone, and nothing is copied or deleted", async () => {
  const page = typedCore().newInkChunkId();
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    [`.ink/zzz999/${page}.inkb`]: bytes(4, 5),
  });
  const before = await filesUnder(fs, ".ink");
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf("zzz999"), null);
  assert.equal(await notes.pathOf(ID), NOTE, "the owned note is still found");

  assert.deepEqual(await filesUnder(fs, ".ink"), before, "the orphan folder is kept exactly as it was");
  assert.equal(await fs.stat("proj/notes/Method.ink/zzz999"), null);
  assert.equal(await fs.stat(`.weaveforge/ink-migrated/zzz999`), null, "no record for an orphan");
  assert.ok(
    reports.some((r) => r.level === "warn" && r.message.includes(".ink/zzz999")),
    "the orphan is reported",
  );
});

test("two notes with the same id: nothing is copied and nothing is lost", async () => {
  const page = typedCore().newInkChunkId();
  const fs = await folderWith({
    "proj/notes/Method.md": noteText(ID),
    "proj/notes/Copy of Method.md": noteText(ID),
    [`${LEGACY}/${page}.inkb`]: bytes(7),
  });
  const before = await filesUnder(fs, LEGACY);
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), null, "neither note takes the strokes");
  assert.equal(await fs.stat("proj/notes/Method.ink"), null);
  assert.equal(await fs.stat("proj/notes/Copy of Method.ink"), null);
  assert.equal(await fs.stat(`.weaveforge/ink-migrated/${ID}`), null, "no record: the copy never ran");
  assert.deepEqual(await filesUnder(fs, LEGACY), before);
  assert.ok(reports.some((r) => r.level === "error" && r.message.includes(ID)), "the clash is reported");
});

test("a note already stripped of its id, found through the id map, still gets its legacy pages beside it", async () => {
  const page = typedCore().newInkChunkId();
  const fs = await folderWith({
    [NOTE]: noteText(null),
    [`${LEGACY}/${page}.inkb`]: bytes(6, 6),
    [ITEM_MAP]: `${JSON.stringify({ [ID]: NOTE }, null, 2)}\n`,
  });
  const { notes } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE, "the old id leads to the stripped note");
  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [6, 6] });
  assert.equal(await fs.readText(RECORD), `${STROKES}\n`);
});

test("an old folder already copied, or holding no strokes, is not reported once its note has lost the id", async () => {
  const page = typedCore().newInkChunkId();
  const fs = await folderWith({
    [NOTE]: noteText(null),
    [`${LEGACY}/${page}.inkb`]: bytes(7),
    [RECORD]: `${STROKES}\n`,
    [".ink/empty1/readme.txt"]: "no strokes",
  });
  const { notes, reports } = locator(fs);

  await notes.copyLegacyInk();

  assert.deepEqual(reports.filter((r) => r.level === "warn"), [], "nothing is owed, so nothing is reported");
  assert.equal(await fs.stat(`${LEGACY}/${page}.inkb`) !== null, true, "the old folder is still kept");
});
