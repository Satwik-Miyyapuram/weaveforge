/**
 * Reopening a PDF re-extracts its text. When its hash matches the stored one,
 * the reader skips the save and the reindex, so a reopen costs no write and
 * reads back a short hash instead of the whole stored text.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { PdfIndexSource } from "@weaveforge/wasm";
import { loadTestCore } from "@/lib/test/load-test-core";
import { pdfTextHash } from "../infrastructure/parts-2";

before(async () => {
  await loadTestCore();
});

const source = (title: string, ...texts: string[]): PdfIndexSource =>
  ({
    paperId: "p1",
    title,
    pages: texts.map((text, pageIndex) => ({ pageIndex, text })),
    extractedAt: new Date().toISOString(),
  }) as unknown as PdfIndexSource;

test("the same title and pages hash alike, whatever the extraction time", () => {
  assert.equal(pdfTextHash(source("A", "one", "two")), pdfTextHash(source("A", "one", "two")));
});

test("a changed page, an extra page, a moved page break or a new title hashes apart", () => {
  const base = pdfTextHash(source("A", "one", "two"));
  assert.notEqual(pdfTextHash(source("A", "one", "TWO")), base);
  assert.notEqual(pdfTextHash(source("A", "one", "two", "three")), base);
  assert.notEqual(pdfTextHash(source("A", "onetwo")), base);
  assert.notEqual(pdfTextHash(source("B", "one", "two")), base);
});

test("text past the storage budget is not part of the hash", () => {
  const big = "x".repeat(1_500_000);
  assert.equal(pdfTextHash(source("A", big, big)), pdfTextHash(source("A", big, `${big}y`)));
});
