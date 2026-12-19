import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { renameLegacyInkPages, renameLegacyInkPagesNamedIn } from "../ink-page-rename";
import { files, setup } from "./file-note-repo-fixture";

before(loadTestCore);

const DIR = "thesis/notes/Methods.note.ink";
const META = `${DIR}/ink.json`;
const A = "01M8SN54RV2JSAT2PJRQRKZK2R";
const B = "01M8SN54RV2JSAT2PJRQRKZK2S";
const C = "01M8SN54RV2JSAT2PJRQRKZK2T";
const chunk = (id: string) => `${DIR}/${id}.inkb`;
const metaText = (order: string[], extra: Record<string, unknown> = {}) =>
  `${JSON.stringify({ "ink-pages": order.length, "ink-paper": "blank", "ink-page-order": order, ...extra }, null, 2)}\n`;

async function inkFolder(fs: MemoryWorkspaceFs): Promise<string[]> {
  return (await files(fs)).filter((p) => p.startsWith(`${DIR}/`)).map((p) => p.slice(DIR.length + 1));
}

async function seed(fs: MemoryWorkspaceFs, pages: Record<string, string>, meta?: string) {
  for (const [id, text] of Object.entries(pages)) await fs.writeFile(chunk(id), text);
  if (meta !== undefined) await fs.writeFile(META, meta);
}

test("old ULID pages become page-<n> in the note's reading order, ink.json follows, the rest of it is kept", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText([B, A], { "ink-hand": "left" });
  await seed(fs, { [A]: "second", [B]: "first" }, meta);
  assert.equal(await renameLegacyInkPages(fs, DIR, meta), true);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb", "page-2.inkb"]);
  assert.equal(await fs.readText(chunk("page-1")), "first");
  assert.equal(await fs.readText(chunk("page-2")), "second");
  const after = JSON.parse(await fs.readText(META)) as Record<string, unknown>;
  assert.deepEqual(after["ink-page-order"], ["page-1", "page-2"]);
  assert.equal(after["ink-hand"], "left");
  assert.equal(after["ink-paper"], "blank");
});

test("a second run changes nothing", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText([A]);
  await seed(fs, { [A]: "ink" }, meta);
  await renameLegacyInkPages(fs, DIR, meta);
  const before = await inkFolder(fs);
  assert.equal(await renameLegacyInkPages(fs, DIR, await fs.readText(META)), false);
  assert.deepEqual(await inkFolder(fs), before);
});

test("new pages already beside old ones keep their names; old ones number past them", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText(["page-1", A, "page-3"]);
  await seed(fs, { "page-1": "one", [A]: "two", "page-3": "three" }, meta);
  await renameLegacyInkPages(fs, DIR, meta);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb", "page-3.inkb", "page-4.inkb"]);
  assert.equal(await fs.readText(chunk("page-4")), "two");
  assert.deepEqual((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-page-order"], ["page-1", "page-4", "page-3"]);
});

test("without an ink.json the pages are renamed and no ink.json is written", async () => {
  const fs = new MemoryWorkspaceFs();
  await seed(fs, { [B]: "b", [A]: "a" });
  assert.equal(await renameLegacyInkPages(fs, DIR, undefined), true);
  assert.deepEqual(await inkFolder(fs), ["page-1.inkb", "page-2.inkb"]);
  assert.deepEqual([await fs.readText(chunk("page-1")), await fs.readText(chunk("page-2"))].sort(), ["a", "b"]);
});

test("an ink.json that does not read leaves every page as it is", async () => {
  const fs = new MemoryWorkspaceFs();
  await seed(fs, { [A]: "a" }, "{ not json");
  assert.equal(await renameLegacyInkPages(fs, DIR, "{ not json"), false);
  assert.deepEqual(await inkFolder(fs), [`${A}.inkb`, "ink.json"]);
});

test("ink.json changed since it was read: nothing is lost, the old pages stay named in it", async () => {
  const fs = new MemoryWorkspaceFs();
  const stale = metaText([A]);
  await seed(fs, { [A]: "a" }, metaText([A], { "ink-hand": "left" }));
  await assert.rejects(renameLegacyInkPages(fs, DIR, stale));
  assert.equal(await fs.readText(chunk(A)), "a", "the old page is kept while ink.json names it");
  assert.deepEqual((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-page-order"], [A]);
});

test("a stop after the copy: the next run reuses the copy instead of copying again", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText([A]);
  await seed(fs, { [A]: "ink", "page-1": "ink" }, meta);
  await renameLegacyInkPages(fs, DIR, meta);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb"]);
  assert.deepEqual((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-page-order"], ["page-1"]);
});

test("a stop after ink.json was rewritten: the next run only removes the old page", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText(["page-1"]);
  await seed(fs, { [A]: "ink", "page-1": "ink" }, meta);
  await renameLegacyInkPages(fs, DIR, meta);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb"]);
  assert.equal(await fs.readText(META), meta);
});

test("two declared pages with the same bytes (two blank pages) stay two pages", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText(["page-1", A, B]);
  await seed(fs, { "page-1": "blank", [A]: "blank", [B]: "blank" }, meta);
  await renameLegacyInkPages(fs, DIR, meta);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb", "page-2.inkb", "page-3.inkb"]);
  assert.deepEqual((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-page-order"], ["page-1", "page-2", "page-3"]);
});

test("a page ink.json names but whose file is gone stays in the order, under a new name", async () => {
  const fs = new MemoryWorkspaceFs();
  const meta = metaText([C, A]);
  await seed(fs, { [A]: "a" }, meta);
  await renameLegacyInkPages(fs, DIR, meta);
  assert.deepEqual((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-page-order"], ["page-1", "page-2"]);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-2.inkb"], "a blank page gets no file");
  assert.equal(await fs.readText(chunk("page-2")), "a");
});

test("a blank old page beside only new pages is renamed past every name the order holds", async () => {
  const fs = new MemoryWorkspaceFs();
  // page-3 is declared but has no file: the blank page must not take its name.
  const meta = metaText(["page-1", "page-2", C, "page-3"]);
  await seed(fs, { "page-1": "one", "page-2": "two" }, meta);
  assert.equal(await renameLegacyInkPages(fs, DIR, meta), true);
  assert.deepEqual((JSON.parse(await fs.readText(META)) as Record<string, unknown>)["ink-page-order"], ["page-1", "page-2", "page-4", "page-3"]);
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb", "page-2.inkb"]);
  assert.equal(await renameLegacyInkPages(fs, DIR, await fs.readText(META)), false, "a second run changes nothing");
});

test("opening the notes renames an ink note's old pages once", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Methods.note.md", "---\nid: n-1\ntitle: Methods\n---\nhello\n");
  const meta = metaText([A]);
  await seed(fs, { [A]: "ink" }, meta);
  await repo.list();
  assert.deepEqual(await inkFolder(fs), ["ink.json", "page-1.inkb"]);
  // A page an editor writes under an old name later in this open is left alone.
  await fs.writeFile(chunk(B), "late");
  await repo.list();
  assert.equal(await fs.readText(chunk(B)), "late");
});

const PAPER = "thesis/papers/causalforge.paper.md";
const PAPER_DIR = "thesis/papers/causalforge.paper.ink";
const header = (order: string) => `<!-- weaveforge-ink ink-pages=2 ink-paper=blank ink-page-order=${order} ink-hand=right -->`;
const paperText = (order: string) => `---
title: causalforge
summary: "${header(order)}\n# causalforge"
---
${header(order)}
# causalforge
`;

test("a paper's old pages become page-<n> in its header order, and every mention in the paper follows", async () => {
  const fs = new MemoryWorkspaceFs();
  const text = paperText(`${B},${A}`);
  await fs.writeFile(PAPER, text);
  await fs.writeFile(`${PAPER_DIR}/${A}.inkb`, "second");
  await fs.writeFile(`${PAPER_DIR}/${B}.inkb`, "first");
  assert.equal(await renameLegacyInkPagesNamedIn(fs, PAPER_DIR, { path: PAPER, text }), true);
  assert.equal(await fs.readText(PAPER), paperText("page-1,page-2"));
  assert.equal(await fs.readText(`${PAPER_DIR}/page-1.inkb`), "first");
  assert.equal(await fs.readText(`${PAPER_DIR}/page-2.inkb`), "second");
  assert.deepEqual((await files(fs)).filter((p) => p.startsWith(PAPER_DIR)), [`${PAPER_DIR}/page-1.inkb`, `${PAPER_DIR}/page-2.inkb`]);
  assert.equal(await renameLegacyInkPagesNamedIn(fs, PAPER_DIR, { path: PAPER, text: await fs.readText(PAPER) }), false);
});

test("a paper edited since it was read keeps its old pages and its header", async () => {
  const fs = new MemoryWorkspaceFs();
  const text = paperText(A);
  await fs.writeFile(PAPER, `${text}edited
`);
  await fs.writeFile(`${PAPER_DIR}/${A}.inkb`, "ink");
  await assert.rejects(renameLegacyInkPagesNamedIn(fs, PAPER_DIR, { path: PAPER, text }));
  assert.equal(await fs.readText(PAPER), `${text}edited
`);
  assert.equal(await fs.readText(`${PAPER_DIR}/${A}.inkb`), "ink");
});

test("opening the notes renames a canvas's and an old .ink.md's pages; the .ink.md header follows", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/board.canvas", JSON.stringify({ nodes: [], edges: [] }));
  await fs.writeFile(`thesis/notes/board.canvas.ink/${A}.inkb`, "canvas");
  const old = `---
id: n-2
title: Old
---
<!-- weaveforge-ink ink-pages=1 ink-paper=blank ink-page-order=${B} -->
hi
`;
  await fs.writeFile("thesis/notes/Old.ink.md", old);
  await fs.writeFile(`thesis/notes/Old.ink/${B}.inkb`, "old");
  await repo.list();
  assert.deepEqual((await files(fs)).filter((p) => p.includes(".ink/") || p.includes(".canvas.ink/")).sort(), [
    "thesis/notes/Old.ink/page-1.inkb",
    "thesis/notes/board.canvas.ink/page-1.inkb",
  ]);
  assert.equal(await fs.readText("thesis/notes/board.canvas.ink/page-1.inkb"), "canvas");
  assert.match(await fs.readText("thesis/notes/Old.ink.md"), /ink-page-order=page-1 -->/);
});

test("opening the notes renames a page ink.json names with no file, beside only new pages", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Methods.note.md", "---\nid: n-1\ntitle: Methods\n---\nhello\n");
  await seed(fs, { "page-1": "ink" }, metaText(["page-1", A]));
  await repo.list();
  assert.deepEqual(JSON.parse(await fs.readText(META))["ink-page-order"], ["page-1", "page-2"]);
});

test("opening the notes looks in no ink folder that holds no old page", async () => {
  const { fs, repo } = setup();
  for (let n = 1; n <= 3; n += 1) await fs.writeFile(`thesis/notes/N${n}.note.md`, `---\nid: n-${n}\ntitle: N${n}\n---\nhi\n`);
  await fs.writeFile("thesis/notes/Methods.note.md", "---\nid: n-9\ntitle: Methods\n---\nhello\n");
  await seed(fs, { "page-1": "ink" }, metaText(["page-1"]));
  const looked: string[] = [];
  const stat = fs.stat.bind(fs);
  const list = fs.list.bind(fs);
  fs.stat = (path) => (path.includes(".ink") && looked.push(path), stat(path));
  fs.list = (path) => (path.includes(".ink") && looked.push(path), list(path));
  await repo.list();
  assert.deepEqual(looked, []);
});
