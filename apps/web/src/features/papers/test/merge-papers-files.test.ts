/**
 * B5: a merged-away duplicate must not come back. With papers as files, the
 * duplicate's file leaves the folder, so a fresh read of the folder (a reload)
 * finds only the kept paper.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { Paper } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import {
  InMemoryAnnotationPinRepository,
  InMemoryAnnotationQuotationTypeRepository,
  InMemoryPaperFieldRepository,
  InMemoryPaperRelationRepository,
  InMemoryReaderAnnotationRepository,
  InMemoryReadingListItemRepository,
} from "@core-test/in-memory";
import { loadTestCore } from "@/lib/test/load-test-core";
import { FilePaperRepository } from "../infrastructure/file-paper-repository";
import { MergePapersUseCase } from "../application/parts-1";
import { LibraryTidyFacade } from "@/container/facades/library-tidy";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";

function paper(id: string, title: string): Paper {
  return {
    id,
    title,
    authors: ["Vaswani"],
    status: "to_read",
    tags: [],
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

test("a merged duplicate's file is gone, so a reload does not bring it back (B5)", async () => {
  const fs = new MemoryWorkspaceFs();
  const papers = new FilePaperRepository(fs, ROOT, { writeIds: true });
  await papers.save(paper("p-1", "Attention Is All You Need"));
  await papers.save(paper("p-2", "Attention Is All You Need"));
  assert.equal((await new FilePaperRepository(fs, ROOT, { writeIds: true }).list()).length, 2);

  let n = 0;
  const merge = new MergePapersUseCase({
    papers,
    annotations: new InMemoryReaderAnnotationRepository(),
    pins: new InMemoryAnnotationPinRepository(),
    quotationTypes: new InMemoryAnnotationQuotationTypeRepository(),
    listItems: new InMemoryReadingListItemRepository(),
    fields: new InMemoryPaperFieldRepository(),
    relations: new InMemoryPaperRelationRepository(),
    newId: () => `new-${++n}`,
    now: () => "2026-11-29T00:00:00.000Z",
  });
  await merge.execute("p-1", ["p-1", "p-2"]);

  const reloaded = await new FilePaperRepository(fs, ROOT, { writeIds: true }).list();
  assert.deepEqual(reloaded.map((p) => p.id), ["p-1"]);
  assert.equal(await new FilePaperRepository(fs, ROOT, { writeIds: true }).getById("p-2"), null);
});

/** The merge as the tidy notice runs it: the facade's scan picks the group, then its merge. */
function tidyFacadeOver(fs: MemoryWorkspaceFs, papers: FilePaperRepository) {
  const merge = new MergePapersUseCase({
    papers,
    annotations: new InMemoryReaderAnnotationRepository(),
    pins: new InMemoryAnnotationPinRepository(),
    quotationTypes: new InMemoryAnnotationQuotationTypeRepository(),
    listItems: new InMemoryReadingListItemRepository(),
    fields: new InMemoryPaperFieldRepository(),
    relations: new InMemoryPaperRelationRepository(),
    newId: () => `new-${Math.random().toString(36).slice(2)}`,
    now: () => "2026-11-29T00:00:00.000Z",
  });
  return new LibraryTidyFacade({ papers, updatePaper: {} as never, resolver: {} as never, mergePapers: merge });
}

test("two id-less duplicate files: tidy scan + merge leaves one file, no weaveforge-id, after reload", async () => {
  const fs = new MemoryWorkspaceFs();
  const papers = new FilePaperRepository(fs, ROOT);
  await papers.save({ ...paper("x", "Attention is all you need"), doi: "10.5555/attn", authors: ["Vaswani"] });
  await papers.save({ ...paper("y", "Attention Is All You Need"), doi: "10.5555/attn", venue: "NeurIPS" });
  const before = await papers.list();
  assert.equal(before.length, 2);
  assert.ok(before.every((p) => !Object.values(fs.toRecord()).some((t) => t.includes("weaveforge-id"))));

  const facade = tidyFacadeOver(fs, papers);
  const scan = await facade.scan();
  assert.equal(scan.duplicates.length, 1, "the tidy scan must find the id-less pair");
  const group = scan.duplicates[0]!;
  assert.deepEqual([...group.ids].sort(), before.map((p) => p.id).sort());
  await facade.merge(group.keepId ?? group.ids[0]!, group.ids);

  const reloaded = await new FilePaperRepository(fs, ROOT).list();
  assert.equal(reloaded.length, 1, "exactly one paper file is left");
  assert.equal(reloaded[0]!.doi, "10.5555/attn");
  assert.equal(reloaded[0]!.venue, "NeurIPS", "the duplicate's fields are merged in");
  assert.ok(
    !Object.values(fs.toRecord()).some((t) => /^weaveforge-id:/m.test(t)),
    "no weaveforge-id line was written",
  );
});

test("one old weaveforge-id file and one id-less file: merge keeps one file, reload finds it", async () => {
  const fs = new MemoryWorkspaceFs();
  await new FilePaperRepository(fs, ROOT, { writeIds: true }).save({ ...paper("old-7", "Attention is all you need"), doi: "10.5555/attn" });
  const plain = new FilePaperRepository(fs, ROOT);
  await plain.save({ ...paper("z", "Attention Is All You Need"), doi: "10.5555/attn" });
  const before = await plain.list();
  assert.equal(before.length, 2);

  const facade = tidyFacadeOver(fs, plain);
  const scan = await facade.scan();
  assert.equal(scan.duplicates.length, 1, "the tidy scan must find the mixed pair");
  const group = scan.duplicates[0]!;
  await facade.merge(group.keepId ?? group.ids[0]!, group.ids);

  const reloaded = await new FilePaperRepository(fs, ROOT).list();
  assert.equal(reloaded.length, 1, "exactly one paper file is left");
  assert.equal(reloaded[0]!.doi, "10.5555/attn");
});

test("two files stamped with the same weaveforge-id: tidy scan finds the pair and merge leaves one file", async () => {
  const fs = new MemoryWorkspaceFs();
  // A copied file: both carry the same stamp.
  const first = await new FilePaperRepository(fs, ROOT, { writeIds: true }).save({
    ...paper("same-1", "Attention is all you need"),
    doi: "10.5555/attn",
  });
  assert.equal(first, "same-1");
  const [path] = Object.keys(fs.toRecord()).filter((p) => p.endsWith(".paper.md"));
  const text = fs.toRecord()[path!]!;
  const copy = text.replace(/^title: .*$/m, "title: Attention Is All You Need\nvenue: NeurIPS");
  await fs.writeFile(path!.replace(".paper.md", "-2.paper.md"), copy);
  const papers = new FilePaperRepository(fs, ROOT);
  const before = await papers.list();
  assert.equal(before.length, 2);
  assert.equal(new Set(before.map((p) => p.id)).size, 2, "each file is its own paper");

  const facade = tidyFacadeOver(fs, papers);
  const scan = await facade.scan();
  assert.equal(scan.duplicates.length, 1, "the tidy scan must find the same-id pair");
  const group = scan.duplicates[0]!;
  await facade.merge(group.keepId ?? group.ids[0]!, group.ids);

  const reloaded = await new FilePaperRepository(fs, ROOT).list();
  assert.equal(reloaded.length, 1, "exactly one paper file is left");
  assert.equal(reloaded[0]!.venue, "NeurIPS", "the duplicate's fields are merged in");
  assert.ok(
    !Object.values(fs.toRecord()).some((t) => /^weaveforge-id: .*papers\//m.test(t)),
    "a path is never written as an id",
  );
});
