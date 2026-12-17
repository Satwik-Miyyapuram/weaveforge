import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { VaultPage } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { readyCore } from "@/lib/rust-core";
import { FileNoteRepository } from "../file-note-repo";

before(loadTestCore);

const NOTE = "thesis/notes/Sketch.note.md";
const META = "thesis/notes/Sketch.note.ink/meta.json";

function inkBody(text: string, pages = 2): string {
  const core = readyCore();
  return core.writeInkNoteBody({ ...core.readInkNoteBody("").meta, pages }, text);
}

function page(body: string): VaultPage {
  return { id: "n-1", title: "Sketch", body, sortOrder: 0, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" };
}

function setup() {
  const fs = new MemoryWorkspaceFs();
  const writes: string[] = [];
  const write = fs.writeFile.bind(fs);
  fs.writeFile = async (path, data) => {
    writes.push(path);
    return write(path, data);
  };
  const writeIf = fs.writeTextIf!.bind(fs);
  fs.writeTextIf = async (path, text, expected) => {
    writes.push(path);
    return writeIf(path, text, expected);
  };
  return { fs, writes, repo: new FileNoteRepository(fs, "thesis") };
}

test("saving an ink note keeps the md clean: the ink header goes to meta.json in its strokes folder", async () => {
  const { fs, repo } = setup();
  const body = inkBody("# Typed text\n");
  await repo.save(page(body));
  const md = await fs.readText(NOTE);
  assert.ok(!md.includes("weaveforge-ink"), md);
  assert.ok(md.endsWith("# Typed text\n"), md);
  assert.ok(await fs.stat(META), "meta.json written");
  assert.equal((await repo.getById(NOTE))?.body, body, "reads back as the same ink body");
});

test("an ink body with a leading blank line reads back exactly", async () => {
  const { repo } = setup();
  const body = inkBody("\n\nafter blanks\n");
  await repo.save(page(body));
  assert.equal((await repo.getById(NOTE))?.body, body);
});

test("a note file that still holds the ink header migrates on read and reads back the same", async () => {
  const { fs, repo } = setup();
  const body = inkBody("old text\n", 3);
  await fs.writeFile(NOTE, `---\ntitle: Sketch\n---\n${body}`);
  assert.equal((await repo.getById(NOTE))?.body, body);
  assert.ok(!(await fs.readText(NOTE)).includes("weaveforge-ink"), "header moved out of the md");
  assert.ok(await fs.stat(META), "meta.json written");
  assert.equal((await repo.getById(NOTE))?.body, body, "still the same after migration");
});

test("changing only the ink meta writes only meta.json", async () => {
  const { fs, writes, repo } = setup();
  await repo.save(page(inkBody("text\n", 2)));
  const md = await fs.readText(NOTE);
  const seen = await repo.getById(NOTE);
  writes.length = 0;
  await repo.save({ ...seen!, body: inkBody("text\n", 4) }, seen!);
  assert.deepEqual(writes, [META]);
  assert.equal(await fs.readText(NOTE), md);
  assert.equal((await repo.getById(NOTE))?.body, inkBody("text\n", 4));
});

test("saving an unchanged ink note writes nothing", async () => {
  const { writes, repo } = setup();
  await repo.save(page(inkBody("same\n")));
  const seen = await repo.getById(NOTE);
  writes.length = 0;
  await repo.save(seen!, seen!);
  assert.deepEqual(writes, []);
});

test("an ink note saved as plain text drops its meta.json", async () => {
  const { fs, repo } = setup();
  await repo.save(page(inkBody("text\n")));
  const seen = await repo.getById(NOTE);
  await repo.save({ ...seen!, body: "plain now\n" }, seen!);
  assert.equal(await fs.stat(META), null);
  assert.equal((await repo.getById(NOTE))?.body, "plain now\n");
});

test("an outside edit to the md of an ink note is no conflict for a save that started after it", async () => {
  const { fs, repo } = setup();
  await repo.save(page(inkBody("v1\n")));
  const md = await fs.readText(NOTE);
  await fs.writeFile(NOTE, md.replace("v1", "v2"));
  const seen = await repo.getById(NOTE);
  assert.equal(seen?.body, inkBody("v2\n"));
  await repo.save({ ...seen!, body: inkBody("v3\n") });
  assert.equal((await repo.getById(NOTE))?.body, inkBody("v3\n"));
});

test("a plain note beside a strokes folder without meta.json stays plain", async () => {
  const { fs, repo } = setup();
  await repo.save(page("just text\n"));
  await fs.writeFile("thesis/notes/Sketch.note.ink/01A.inkb", "page");
  assert.equal((await repo.getById(NOTE))?.body, "just text\n");
});

test("a legacy .ink.md keeps its meta in its frontmatter and writes no meta.json", async () => {
  const { fs, repo } = setup();
  await fs.writeFile("thesis/notes/Old.ink.md", "---\nweaveforge-type: ink_page\ntitle: Old\nink-pages: 2\n---\nhello\n");
  const old = (await repo.list()).find((p) => p.title === "Old")!;
  assert.ok(readyCore().isInkNoteBody(old.body));
  await repo.save({ ...old, body: inkBody("hello again\n") }, old);
  assert.equal(await fs.stat("thesis/notes/Old.ink/meta.json"), null);
  assert.ok((await fs.readText("thesis/notes/Old.ink.md")).includes("hello again"));
});
