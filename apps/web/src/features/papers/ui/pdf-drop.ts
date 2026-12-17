/**
 * The container, PDFium and the PDF byte cache behind {@link addPaperFromPdf}.
 */

import type { Paper } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { getReaderPdfByteCache } from "@/features/reader/application/parts-3";
import {
  addPaperFromPdf,
  type PdfDropDeps,
  type PdfDropOutcome,
  type PdfFileLike,
  type PdfText,
  scaffoldNewPaperNote,
} from "../application/parts-2";

async function readPdf(bytes: ArrayBuffer): Promise<PdfText> {
  const { readWithPdfium } = await import("@/lib/pdfium");
  const text = await readWithPdfium(new Uint8Array(bytes), (doc) => ({ text: doc.pageText(0), title: doc.title() }));
  if (!text) throw new Error("PDFium could not read the file");
  return text;
}

const NO_CACHE = "This browser cannot keep a PDF — open a workspace folder first.";

function deps(): PdfDropDeps {
  const papers = getContainer().papers;
  return {
    online: () => typeof navigator === "undefined" || navigator.onLine,
    readPdf,
    importRef: (ref) => papers.importPaper.importRef(ref),
    addByTitle: (title, doi) => papers.addPaper.add(doi ? { title, doi } : { title }),
    hasPdf: async (paperId) => (await getReaderPdfByteCache()?.has(paperId)) ?? false,
    keepPdf: async (paperId, bytes) => {
      const cache = getReaderPdfByteCache();
      if (!cache) throw new Error(NO_CACHE);
      await cache.set(paperId, bytes);
    },
    afterCreate: async (paper: Paper) => {
      const saved = await scaffoldNewPaperNote(paper, papers.updatePaper);
      await getContainer().zotero.autoPush(saved);
    },
  };
}

/** One file after another: each lookup hits the same providers, and order keeps the toast honest. */
export async function addPdfFiles(files: readonly PdfFileLike[]): Promise<PdfDropOutcome[]> {
  // Asked before any paper is made, so none is left without the file it came from.
  if (!getReaderPdfByteCache()) throw new Error(NO_CACHE);
  const d = deps();
  const out: PdfDropOutcome[] = [];
  for (const file of files) out.push(await addPaperFromPdf(file, d));
  return out;
}
