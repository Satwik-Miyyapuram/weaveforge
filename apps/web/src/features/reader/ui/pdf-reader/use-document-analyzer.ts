"use client";

import { useEffect, useRef, useState } from "react";
import { type DocumentAnalysis, type ParsedReference, type PdfLink, type ReaderOutlineItem } from "@weaveforge/core";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection } from "@/lib/format-error";
import type { PageTextItem, ReaderReferenceIndex } from "@weaveforge/wasm";
import type { AnalysisRequest, AnalysisResponse, AnalysisWorkerPage } from "../../infrastructure/analysis.worker";
import { readyCore } from "@/lib/rust-core";

/** The page the reader hands the analyzer: its text items and `/Link` annotations. */
export interface ReaderInputPage {
  pageNumber: number;
  items: readonly PageTextItem[];
  links?: readonly PdfLink[];
}

/** The overlay index, with references typed as the parsed entries the overlay reads. */
export type ReferenceIndex = ReaderReferenceIndex<ParsedReference>;

/**
 * What the reader keeps of an analysis: everything but the per-page text,
 * which no consumer reads and which grows with the page count (P3).
 */
export type ReaderAnalysis = Omit<DocumentAnalysis, "pages">;

function withoutPages({ pages: _pages, ...kept }: DocumentAnalysis): ReaderAnalysis {
  return kept;
}

const EMPTY_INDEX: ReferenceIndex = {
  references: [],
  byIndex: new Map(),
  mentionsByPage: new Map(),
  bodyFontSize: 0,
  fingerprint: "",
};

const EMPTY_ANALYSIS: ReaderAnalysis = {
  sections: [],
  references: [],
  citations: [],
  figures: [],
  fingerprint: "",
};

let workerInstance: Worker | null = null;
let currentRequestId = 1;

function getWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    workerInstance ??= new Worker(
      new URL("../../infrastructure/analysis.worker.ts", import.meta.url),
    );
    return workerInstance;
  } catch {
    return null;
  }
}

export interface UseDocumentAnalyzerInput {
  /** null: the reader let its copy of the pages go (P3); keep the last result. */
  pages: readonly ReaderInputPage[] | null;
  outline: readonly ReaderOutlineItem[];
  /** Reads every page again when the outline changes after `pages` went null (late bookmarks); the pages read are analysed, then let go. */
  reloadPages?: (() => Promise<readonly ReaderInputPage[]>) | undefined;
}

/**
 * The analysis and its index, computed here when there is no worker or the
 * worker failed: one analysis pass yields both. Null (and logged) on failure.
 */
export function analyzeInThread(
  pages: readonly ReaderInputPage[],
  outline: readonly ReaderOutlineItem[],
): { analysis: DocumentAnalysis; index: ReferenceIndex } | null {
  try {
    const analysis = readyCore().analyzePdfDocument(
      pages.map((page) => ({ pageNumber: page.pageNumber, items: [...page.items], links: [...(page.links ?? [])] })),
      outline,
    ) as DocumentAnalysis;
    return { analysis, index: readyCore().indexFromAnalysis<ParsedReference>(analysis, pages) };
  } catch (err) {
    logToApp({
      level: "warn",
      source: "reader",
      message: "Document analysis failed; citations are not linked",
      detail: err instanceof Error ? (err.stack ?? describeRejection(err)) : describeRejection(err),
    });
    return null;
  }
}

export interface DocumentAnalyzerResult {
  /** The overlay-shaped index derived from the analysis. */
  index: ReferenceIndex;
  /** The structured analysis itself — sections, entries, citations, figures. Page text is not kept. */
  analysis: ReaderAnalysis;
  progress: number; // 0 - 100
  isAnalyzing: boolean;
  /** The analysis is over for exactly the pages last given, so they can go (P3). */
  settled: boolean;
}

/**
 * Runs the full document analysis off the main thread and hands back both the
 * raw `DocumentAnalysis` (plain arrays, straight from the worker) and the
 * overlay index derived from it. Without a worker, the same analysis runs
 * in-thread, so both paths agree about what is on a page.
 */
export function useDocumentAnalyzer({
  pages,
  outline,
  reloadPages,
}: UseDocumentAnalyzerInput): DocumentAnalyzerResult {
  const [index, setIndex] = useState<ReferenceIndex>(EMPTY_INDEX);
  const [analysis, setAnalysis] = useState<ReaderAnalysis>(EMPTY_ANALYSIS);
  const [progress, setProgress] = useState<number>(0);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [settledFor, setSettledFor] = useState<UseDocumentAnalyzerInput | null>(null);
  const activeId = useRef<number>(0);
  const reloadRef = useRef(reloadPages);
  reloadRef.current = reloadPages;
  // The outline the result in hand was computed with; null before any.
  const analyzedOutline = useRef<readonly ReaderOutlineItem[] | null>(null);

  // Start the worker while the PDF is still being read, so the first
  // analysis does not also pay for spawning it and loading its bundle.
  useEffect(() => {
    getWorker();
  }, []);

  useEffect(() => {
    if (pages === null) {
      // Keep the result; drop the last reference to the pages so they can go.
      setSettledFor(null);
      const reload = reloadRef.current;
      if (!reload || analyzedOutline.current === null || analyzedOutline.current === outline) return;
      // The outline changed after the pages went (bookmarks landed late):
      // read the pages again, analyse them with it, then let them go.
      const id = ++currentRequestId;
      activeId.current = id;
      setIsAnalyzing(true);
      let gone = false;
      let stop: () => void = () => {};
      reload().then(
        (again) => {
          if (!gone && activeId.current === id) stop = analyze(again, id, false);
        },
        () => {
          if (!gone && activeId.current === id) setIsAnalyzing(false);
        },
      );
      return () => {
        gone = true;
        stop();
      };
    }
    if (!pages.length) {
      setIndex(EMPTY_INDEX);
      setAnalysis(EMPTY_ANALYSIS);
      setProgress(0);
      setIsAnalyzing(false);
      analyzedOutline.current = null;
      return;
    }
    const id = ++currentRequestId;
    activeId.current = id;
    return analyze(pages, id, true);

    /** Analyses `input` with the current outline; returns the cleanup. `settle` marks the result final for `input` (not for re-read pages, which must not be kept). */
    function analyze(input: readonly ReaderInputPage[], id: number, settle: boolean): () => void {
      setIsAnalyzing(true);
      setProgress(5);

      const done = () => {
        analyzedOutline.current = outline;
        if (settle) setSettledFor({ pages: input, outline });
      };

      const worker = getWorker();

      if (!worker) {
        // No Worker in this environment: analyse here.
        const result = analyzeInThread(input, outline);
        if (activeId.current === id) {
          if (result) {
            setIndex(result.index);
            setAnalysis(withoutPages(result.analysis));
            setProgress(100);
          }
          setIsAnalyzing(false);
          done();
        }
        return () => {};
      }

      const workerPages: AnalysisWorkerPage[] = input.map((page) => ({
        pageNumber: page.pageNumber,
        items: [...page.items],
        links: [...(page.links ?? [])],
      }));

      const handleMessage = (event: MessageEvent<AnalysisResponse>) => {
        const data = event.data;
        if (!data || data.id !== id || activeId.current !== id) return;

        if (data.type === "progress") {
          setProgress(data.percent);
        } else if (data.type === "complete") {
          setAnalysis(withoutPages(data.analysis));
          setIndex(readyCore().indexFromAnalysis<ParsedReference>(data.analysis, input));
          setProgress(100);
          setIsAnalyzing(false);
          done();
          cleanup();
        } else if (data.type === "error") {
          // Fall back to in-thread calculation on worker error
          fallBack();
          setProgress(100);
          setIsAnalyzing(false);
          done();
          cleanup();
        }
      };

      const handleError = () => {
        if (activeId.current !== id) return;
        fallBack();
        setProgress(100);
        setIsAnalyzing(false);
        done();
        cleanup();
      };

      const cleanup = () => {
        worker.removeEventListener("message", handleMessage);
        worker.removeEventListener("error", handleError);
      };

      worker.addEventListener("message", handleMessage);
      worker.addEventListener("error", handleError);

      worker.postMessage({
        id,
        pages: workerPages,
        outline: [...outline],
      } satisfies AnalysisRequest);

      return cleanup;

      function fallBack(): void {
        const result = analyzeInThread(input, outline);
        if (!result) return;
        setIndex(result.index);
        setAnalysis(withoutPages(result.analysis));
      }
    }
  }, [pages, outline]);

  const settled = pages !== null && settledFor?.pages === pages && settledFor.outline === outline;
  return { index, analysis, progress, isAnalyzing, settled };
}
