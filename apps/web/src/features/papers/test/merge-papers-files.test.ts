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
