import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { ReportSection } from "@weaveforge/core";
import { NotFoundError, ReportSectionValidationError } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { FileReportSectionRepository } from "../file-report-section-repo";

before(loadTestCore);

function setup() {
  const fs = new MemoryWorkspaceFs();
  return { fs, repo: new FileReportSectionRepository(fs, () => "thesis") };
}

function section(over: Partial<ReportSection> = {}): ReportSection {
  return {
    id: crypto.randomUUID(),
    title: "Introduction",
    status: "not_started",
    wordCount: 0,
    sortOrder: 0,
    createdAt: "2026-06-24T00:00:00.000Z",
    ...over,
  };
}

test("T4: every field round-trips; unicode and duplicate titles are two files", async () => {
  const { fs, repo } = setup();
  const full = section({
    title: "Ünïcode: «résumé» / 1",
    sectionNo: "3.2",
    parentId: "p1",
    status: "review",
    wordCount: 1200,
    targetWords: 3000,
    deadline: "2026-07-01",
    draftUrl: "https://overleaf.com/x",
    notes: "Body with [[Some Note]] link.\n\nSecond paragraph.",
    sortOrder: 4,
  });
  const twin = section({ title: full.title });
  await repo.save(full);
  await repo.save(twin);
  const { updatedAt, ...got } = (await repo.getById(full.id))!;
  assert.match(got.id, /^thesis\/.+\.report\.md$/, "a new section's id is its path");
  assert.deepEqual(got, { ...full, id: got.id });
  assert.match(updatedAt ?? "", /^\d{4}-\d\d-\d\dT/);
  assert.equal((await repo.getById(twin.id))?.title, full.title);
  const files: string[] = [];
  for await (const e of fs.walk("thesis")) if (e.kind === "file") files.push(e.path);
  assert.equal(files.length, 2);
});

test("every save stamps a new updatedAt, so a stale AI revision is caught", async () => {
  const { repo } = setup();
  const s = section({ updatedAt: "2000-01-01T00:00:00.000Z" });
  await repo.save(s);
  const saved = (await repo.getById(s.id))!.updatedAt!;
  assert.notEqual(saved, s.updatedAt);
  const noted = await repo.setNotes(s.id, "new words");
  assert.ok(noted.updatedAt! > saved, "an update moves updatedAt forward");
  assert.equal((await repo.getById(s.id))!.updatedAt, noted.updatedAt);
  const again = await repo.setStatus(s.id, "done");
  assert.ok(again.updatedAt! > noted.updatedAt!, "back-to-back updates never share a revision");
  const made = await repo.add({ title: "New" });
  assert.equal((await repo.getById(made.id))!.updatedAt, made.updatedAt);
  assert.ok(made.updatedAt);
});

test("getById is null when absent; save upserts on id", async () => {
  const { repo } = setup();
  assert.equal(await repo.getById("nope"), null);
  const id = crypto.randomUUID();
  await repo.save(section({ id, title: "v1" }));
  await repo.save(section({ id, title: "v2" }));
  assert.equal((await repo.getById(id))?.title, "v2");
  assert.equal((await repo.list()).length, 1);
});

test("list filters by status, top level, title; orders by sortOrder then sectionNo", async () => {
  const { repo } = setup();
  const chap = section({ sortOrder: 2, sectionNo: "2", status: "done", title: "Methods" });
  const child = section({ sortOrder: 1, sectionNo: "2.1", parentId: chap.id, title: "Data" });
  const first = section({ sortOrder: 1, sectionNo: "1", title: "Intro" });
  for (const s of [chap, child, first]) await repo.save(s);
  const titles = (list: ReportSection[]) => list.map((s) => s.title);
  assert.deepEqual(titles(await repo.list()), ["Intro", "Data", "Methods"]);
  assert.deepEqual(titles(await repo.list({ status: "done" })), ["Methods"]);
  assert.deepEqual(titles(await repo.list({ parentId: null })), ["Intro", "Methods"]);
  assert.deepEqual(titles(await repo.list({ parentId: chap.id })), ["Data"]);
  assert.deepEqual(titles(await repo.list({ titleContains: "METH" })), ["Methods"]);
});

test("getTree nests children by sortOrder", async () => {
  const { repo } = setup();
  await repo.save(section({ sectionNo: "3", title: "Chapter" }));
  const chapId = (await repo.list())[0]!.id;
  await repo.save(section({ parentId: chapId, sectionNo: "3.2", sortOrder: 2, title: "Two" }));
  await repo.save(section({ parentId: chapId, sectionNo: "3.1", sortOrder: 1, title: "One" }));
  const tree = await repo.getTree();
  assert.equal(tree.length, 1);
  assert.deepEqual(tree[0]!.children.map((c) => c.section.title), ["One", "Two"]);
});

test("add validates and saves; setTitle trims and rejects blank", async () => {
  const { repo } = setup();
  await assert.rejects(repo.add({ title: "  " }), ReportSectionValidationError);
  const made = await repo.add({ title: "Results" });
  assert.deepEqual(await repo.getById(made.id), made);
  assert.equal((await repo.setTitle(made.id, "  Findings ")).title, "Findings");
  await assert.rejects(repo.setTitle(made.id, " "), ReportSectionValidationError);
  await assert.rejects(repo.setTitle("missing", "x"), NotFoundError);
});

test("setParent moves, refuses a loop, and moves back to the top", async () => {
  const { repo } = setup();
  const a = await repo.add({ title: "A" });
  const b = await repo.add({ title: "B" });
  assert.equal((await repo.setParent(b.id, a.id)).parentId, a.id);
  await assert.rejects(repo.setParent(a.id, b.id), ReportSectionValidationError);
  await assert.rejects(repo.setParent(a.id, a.id), ReportSectionValidationError);
  await assert.rejects(repo.setParent(a.id, "missing"), NotFoundError);
  assert.equal((await repo.setParent(b.id, null)).parentId, undefined);
});

test("setStatus refuses a status outside the known set and saves nothing", async () => {
  const { repo } = setup();
  const s = await repo.add({ title: "Bad status" });
  await assert.rejects(repo.setStatus(s.id, "bogus" as never), ReportSectionValidationError);
  assert.equal((await repo.getById(s.id))?.status, "not_started");
});

test("setStatus, setProgress, setNotes keep word count in sync", async () => {
  const { repo } = setup();
  const s = await repo.add({ title: "S" });
  assert.equal((await repo.setStatus(s.id, "drafting")).status, "drafting");
  assert.equal((await repo.setProgress(s.id, 42)).wordCount, 42);
  await assert.rejects(repo.setProgress(s.id, -1), ReportSectionValidationError);
  const noted = await repo.setNotes(s.id, "three small words");
  assert.equal(noted.notes, "three small words");
  assert.equal(noted.wordCount, 3);
  const cleared = await repo.setNotes(s.id, "   ");
  assert.equal(cleared.notes, undefined);
  assert.equal(cleared.wordCount, 0);
});

test("delete and remove move the file to the trash", async () => {
  const { fs, repo } = setup();
  const a = await repo.add({ title: "A" });
  const b = await repo.add({ title: "B" });
  await repo.delete(a.id);
  await repo.remove(b.id);
  assert.equal((await repo.list()).length, 0);
  let trashed = 0;
  for await (const e of fs.walk(".weaveforge/trash")) if (e.kind === "file") trashed += 1;
  assert.equal(trashed, 2);
});

/** Rewrites the file holding `from` as another app would; returns its path. */
async function editOutside(fs: MemoryWorkspaceFs, from: string, to: string): Promise<string> {
  for await (const e of fs.walk("")) {
    if (e.kind !== "file") continue;
    const text = await fs.readText(e.path);
    if (text.includes(from)) {
      await fs.writeFile(e.path, text.replace(from, to));
      return e.path;
    }
  }
  throw new Error(`no file holds ${from}`);
}

/** The texts of every file except `path`. */
async function othersThan(fs: MemoryWorkspaceFs, path: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of fs.walk("")) if (e.kind === "file" && e.path !== path) out.push(await fs.readText(e.path));
  return out;
}
test("setNotes from a stale base keeps the outside edit and puts mine in a conflict copy", async () => {
  const { fs, repo } = setup();
  const s = section({ notes: "first words" });
  await repo.save(s);
  const path = await editOutside(fs, "first words", "their words");
  await assert.rejects(repo.setNotes(s.id, "my words", "first words"), (e: Error) => e.name === "ConflictError");
  assert.equal((await repo.getById(s.id))?.notes, "their words");
  assert.ok((await othersThan(fs, path)).some((t) => t.includes("my words")), "mine is kept in a copy");
});

test("setNotes twice, each based on what the last one wrote, both go through", async () => {
  const { repo } = setup();
  const s = section({ notes: "a" });
  await repo.save(s);
  const one = await repo.setNotes(s.id, "b", "a");
  await repo.setNotes(s.id, "c", one.notes ?? "");
  assert.equal((await repo.getById(s.id))?.notes, "c");
});
test("add returns the id it is stored under: a path ending .report.md, found and updated in place", async () => {
  const { fs, repo } = setup();
  const made = await repo.add({ title: "New" });
  assert.match(made.id, /\.report\.md$/);
  assert.equal((await repo.getById(made.id))?.title, "New");
  await repo.setTitle(made.id, "Renamed");
  assert.equal((await repo.getById(made.id))?.title, "Renamed");
  const paths: string[] = [];
  for await (const e of fs.walk("")) if (e.kind === "file") paths.push(e.path);
  assert.deepEqual(paths, [made.id]);
});

test("pathOf names the file that holds a section, and null for one no file holds", async () => {
  const { repo } = setup();
  const s = section({ title: "Method" });
  await repo.save(s);
  const path = await repo.pathOf(s.id);
  assert.equal(path, "thesis/report/Method.report.md");
  assert.equal(await repo.pathOf(crypto.randomUUID()), null);
});
