/**
 * What the analysis worker does with one request, apart from the worker, so a
 * test can run it. The outline and the overlay index are built here as well as
 * the analysis: each is a pass of every text run through wasm, and only the
 * results cross back to the main thread.
 */

import type {
  DocumentAnalysis,
  OutlineTextItem,
  ParsedReference,
  PdfLink,
  ReaderOutlineItem,
} from "@weaveforge/core";
import type { RustCore } from "@/lib/rust-core";
import type { PageTextItem, ReaderReferenceIndex } from "@weaveforge/wasm";

export interface AnalysisWorkerPage {
  pageNumber: number;
  items: PageTextItem[];
  links: PdfLink[];
}

export type AnalysisRequest =
  | { id: number; kind: "analysis"; pages: AnalysisWorkerPage[]; outline: ReaderOutlineItem[] }
  | { id: number; kind: "outline"; pages: OutlineTextItem[][] };

export type AnalysisResponse =
  | { id: number; type: "progress"; percent: number }
  | { id: number; type: "complete"; analysis: DocumentAnalysis; index: ReaderReferenceIndex<ParsedReference> }
  | { id: number; type: "outline"; outline: ReaderOutlineItem[] }
  | { id: number; type: "error"; message: string };

export function runAnalysisJob(request: AnalysisRequest, core: RustCore): AnalysisResponse {
  const { id } = request;
  try {
    if (request.kind === "outline") {
      return { id, type: "outline", outline: core.outlineFromText(request.pages) };
    }
    const analysis = core.analyzePdfDocument(request.pages, request.outline) as DocumentAnalysis;
    const index = core.indexFromAnalysis<ParsedReference>(analysis, request.pages);
    return { id, type: "complete", analysis, index };
  } catch (err) {
    return { id, type: "error", message: err instanceof Error ? err.message : String(err) };
  }
}
