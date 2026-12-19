/**
 * The one-time copy of the old `.ink/<weaveforge-id>/` folder beside its note (FolderInkNotes).
 * Nothing in the old folder is written; it moves to the trash only once every file in it has its
 * bytes beside the note. A page that is already beside the note is never overwritten.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { FolderInkNotes, type InkFolderReport } from "../infrastructure/parts";
import { loadTestCore } from "@/lib/test/load-test-core";
import { testChunkId } from "./test-chunk-id";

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

/** Every file under the trash with its bytes, keyed by the path below `.weaveforge/trash/<day>/`. */
async function trashed(fs: MemoryWorkspaceFs): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {};
  for (const [path, data] of Object.entries(await filesUnder(fs, ".weaveforge/trash"))) {
    out[path.split("/").slice(3).join("/")] = data;
  }
  return out;
}

test("a legacy page is copied beside its note under the note's name; the record is written; the old folder goes to the trash", async () => {
  const page = testChunkId();
  const fs = await folderWith({ [NOTE]: noteText(ID), [`${LEGACY}/${page}.inkb`]: bytes(1, 2, 3) });
  const before = await filesUnder(fs, LEGACY);
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE);

  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [1, 2, 3] });
  assert.equal(await fs.readText(RECORD), `${STROKES}\n`, "the record names the folder the pages were copied to");
  assert.equal(await fs.stat(LEGACY), null, "the old folder is gone");
  assert.deepEqual(await trashed(fs), before, "its files are in the trash, unchanged");
  assert.deepEqual(
    reports.filter((r) => r.level !== "info"),
    [],
    "a clean copy reports nothing but info",
  );
});

test("re-running the copy is a no-op: no duplicate page, and a page already beside the note is never overwritten", async () => {
  const page = testChunkId();
  const fs = await folderWith({ [NOTE]: noteText(ID), [`${LEGACY}/${page}.inkb`]: bytes(1, 1) });
  await fs.mkdirp(STROKES);
  await fs.writeFile(`${STROKES}/${page}.inkb`, bytes(9, 9));

  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);
  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [9, 9] }, "the note's own page wins");

  // A second, fresh scan (a new app session) finds the record and copies nothing again.
  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);
  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/${page}.inkb`]: [9, 9] });
  assert.equal(Object.keys(await filesUnder(fs, STROKES)).length, 1);
  assert.deepEqual(await filesUnder(fs, LEGACY), { [`${LEGACY}/${page}.inkb`]: [1, 1] }, "bytes found nowhere else keep the old folder");
});

test("a copied folder goes to the trash on a later scan, even after its pages were renamed page-<n>", async () => {
  const page = testChunkId();
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    [`${LEGACY}/${page}.inkb`]: bytes(3, 4),
    [`${LEGACY}/migrated`]: "marker",
    [RECORD]: `${STROKES}
`,
    [`${STROKES}/page-1.inkb`]: bytes(3, 4),
  });

  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);

  assert.equal(await fs.stat(LEGACY), null);
  assert.equal(await fs.stat(".ink"), null, "the emptied .ink folder goes too");
  assert.deepEqual(await filesUnder(fs, STROKES), { [`${STROKES}/page-1.inkb`]: [3, 4] }, "the note's pages are untouched");
  assert.deepEqual(Object.keys(await trashed(fs)).sort(), [`${LEGACY}/${page}.inkb`, `${LEGACY}/migrated`].sort());
});

test("a copied folder holding a file the copy never takes, or a sub-folder, is kept", async () => {
  const page = testChunkId();
  for (const extra of [`${LEGACY}/notes.txt`, `${LEGACY}/sub/x.inkb`]) {
    const fs = await folderWith({
      [NOTE]: noteText(ID),
      [`${LEGACY}/${page}.inkb`]: bytes(3, 4),
      [extra]: bytes(8),
      [RECORD]: `${STROKES}
`,
      [`${STROKES}/page-1.inkb`]: bytes(3, 4),
    });

    assert.equal(await locator(fs).notes.pathOf(ID), NOTE);

    assert.ok(await fs.stat(extra), `${extra} is kept`);
    assert.ok(await fs.stat(`${LEGACY}/${page}.inkb`));
    assert.deepEqual(await trashed(fs), {});
  }
});

test("without the record nothing goes to the trash, even when the bytes match", async () => {
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    [`${LEGACY}/notes.txt`]: bytes(3, 4),
    [`${STROKES}/page-1.inkb`]: bytes(3, 4),
  });

  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);

  assert.ok(await fs.stat(`${LEGACY}/notes.txt`));
  assert.deepEqual(await trashed(fs), {});
});

test("a legacy folder that no note owns is left alone, and nothing is copied or deleted", async () => {
  const page = testChunkId();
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
  const page = testChunkId();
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
  const page = testChunkId();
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

test("a stripped note's old folder, once copied and trashed, is not reported as a stray", async () => {
  const page = testChunkId();
  const fs = await folderWith({
    [NOTE]: noteText(null),
    [`${LEGACY}/${page}.inkb`]: bytes(6, 7),
    [ITEM_MAP]: `${JSON.stringify({ [ID]: NOTE }, null, 2)}\n`,
  });
  // Like a disk, listing a folder that is gone fails.
  const list = fs.list.bind(fs);
  fs.list = async (dir) => {
    if (dir && !(await fs.stat(dir))) throw new Error(`no folder ${dir}`);
    return list(dir);
  };
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE);
  assert.equal(await fs.stat(LEGACY), null, "the copied folder is in the trash");
  assert.deepEqual(reports.filter((r) => r.level !== "info"), [], "a trashed folder is no stray");
});

test("a folder no note owns goes to the trash once every page in it has its bytes in some strokes folder", async () => {
  const page = testChunkId();
  const PAPER = "proj/papers/Attention.paper.md";
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    [PAPER]: "---\ntitle: Attention\n---\n",
    // Copied before the paper dropped its id, then renamed page-<n>.
    "proj/papers/Attention.paper.ink/page-1.inkb": bytes(5, 6),
    [`.ink/zzz999/${page}.inkb`]: bytes(5, 6),
    [`.ink/zzz999/migrated`]: "marker",
  });
  const before = await filesUnder(fs, ".ink/zzz999");
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE);

  assert.equal(await fs.stat(".ink"), null, "the copied folder and the emptied .ink are gone");
  assert.deepEqual(await trashed(fs), before, "its files are in the trash, unchanged");
  assert.deepEqual(await filesUnder(fs, "proj/papers/Attention.paper.ink"), { "proj/papers/Attention.paper.ink/page-1.inkb": [5, 6] });
  assert.ok(!reports.some((r) => r.level === "warn" && r.message.includes(".ink/zzz999")), "nothing left to report");
});

test("a legacy folder holding no page, only the marker or nothing, goes to the trash, owned or not", async () => {
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    [`${LEGACY}/migrated`]: "marker",
    [`.ink/zzz999/migrated`]: "marker",
  });
  await fs.mkdirp(".ink/empty1");

  assert.equal(await locator(fs).notes.pathOf(ID), NOTE);

  assert.equal(await fs.stat(".ink"), null);
  assert.deepEqual(Object.keys(await trashed(fs)).sort(), [`${LEGACY}/migrated`, ".ink/zzz999/migrated"].sort());
});

test("a folder no note owns stays while one page in it has its bytes nowhere else", async () => {
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    [`${STROKES}/page-1.inkb`]: bytes(5, 6),
    [`.ink/zzz999/${testChunkId()}.inkb`]: bytes(5, 6),
    [`.ink/zzz999/${testChunkId()}.inkb`]: bytes(7, 7),
  });
  const before = await filesUnder(fs, ".ink");
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE);

  assert.deepEqual(await filesUnder(fs, ".ink"), before);
  assert.deepEqual(await trashed(fs), {});
  assert.ok(reports.some((r) => r.level === "warn" && r.message.includes(".ink/zzz999")));
});

test("a canvas's strokes folder beside its .canvas is no stray; one with no canvas beside it is", async () => {
  const fs = await folderWith({
    [NOTE]: noteText(ID),
    "proj/notes/Board.canvas": "{}",
    "proj/notes/Board.canvas.ink/page-1.inkb": bytes(1),
    "proj/notes/Gone.canvas.ink/page-1.inkb": bytes(2),
  });
  const { notes, reports } = locator(fs);

  assert.equal(await notes.pathOf(ID), NOTE);

  const warned = reports.filter((r) => r.level === "warn").map((r) => r.message);
  assert.ok(!warned.some((m) => m.includes("Board.canvas.ink")), "a canvas's own strokes folder is paired");
  assert.ok(warned.some((m) => m.includes("Gone.canvas.ink")), "a strokes folder with no canvas is still reported");
});

test("an old folder already copied, or holding no strokes, is not reported once its note has lost the id", async () => {
  const page = testChunkId();
  const fs = await folderWith({
    [NOTE]: noteText(null),
    [`${LEGACY}/${page}.inkb`]: bytes(7),
    [RECORD]: `${STROKES}\n`,
    [".ink/empty1/readme.txt"]: "no strokes",
  });
  const { notes, reports } = locator(fs);

  await notes.copyLegacyInk();

  assert.deepEqual(reports.filter((r) => r.level === "warn"), [], "nothing is owed, so nothing is reported");
});
