"use client";

import { useEffect, useRef, useState } from "react";
import { type DocumentAnalysis, type OutlineTextItem, type ParsedReference, type PdfLink, type ReaderOutlineItem } from "@weaveforge/core";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection } from "@/lib/format-error";
import type { PageTextItem, ReaderReferenceIndex } from "@weaveforge/wasm";
import type { AnalysisRequest, AnalysisResponse, AnalysisWorkerPage } from "../../infrastructure/analysis-job";
import { readyCore } from "@/lib/rust-core";

/** The page the reader hands the analyzer: its text items and `/Link` annotations. */
export interface ReaderInputPage {
  pageNumber: number;
  items: readonly PageTextItem[];
  links?: readonly PdfLink[];
}

/** The overlay index, with references typed as the parsed entries the overlay reads. */
export type ReferenceIndex = ReaderReferenceIndex<ParsedReference>;

const EMPTY_INDEX: ReferenceIndex = {
  references: [],
  byIndex: new Map(),
  mentionsByPage: new Map(),
  bodyFontSize: 0,
  fingerprint: "",
};

const EMPTY_ANALYSIS: DocumentAnalysis = {
  pages: [],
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

let workerHolders = 0;

/** Holds the worker for one reader; the worker lives while any reader holds it. */
export function acquireAnalysisWorker(): Worker | null {
  workerHolders += 1;
  return getWorker();
}

/**
 * Lets go of the worker. The last reader to let go stops it, so the wasm core
 * it loaded does not stay in memory on screens without a reader.
 */
export function releaseAnalysisWorker(): void {
  if (workerHolders === 0) return;
  workerHolders -= 1;
  if (workerHolders > 0) return;
  workerInstance?.terminate();
  workerInstance = null;
}

/**
 * The outline guessed from the text runs, built in the worker a reader holds
 * so the wasm pass does not stall the pages. Built here when no reader holds
 * one or it fails.
 */
export function outlineOffThread(pages: OutlineTextItem[][]): Promise<ReaderOutlineItem[]> {
  const worker = workerInstance;
  if (!worker) return Promise.resolve(readyCore().outlineFromText(pages));
  const id = ++currentRequestId;
  return new Promise((resolve) => {
    const finish = (outline: ReaderOutlineItem[] | null) => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      resolve(outline ?? readyCore().outlineFromText(pages));
    };
    const onMessage = (event: MessageEvent<AnalysisResponse>) => {
      const data = event.data;
      if (!data || data.id !== id) return;
      finish(data.type === "outline" ? data.outline : null);
    };
    const onError = () => finish(null);
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({ id, kind: "outline", pages } satisfies AnalysisRequest);
  });
}

export interface UseDocumentAnalyzerInput {
  pages: readonly ReaderInputPage[];
  outline: readonly ReaderOutlineItem[];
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
  /** The structured analysis itself — sections, entries, citations, figures. */
  analysis: DocumentAnalysis;
  progress: number; // 0 - 100
  isAnalyzing: boolean;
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
}: UseDocumentAnalyzerInput): DocumentAnalyzerResult {
  const [index, setIndex] = useState<ReferenceIndex>(EMPTY_INDEX);
  const [analysis, setAnalysis] = useState<DocumentAnalysis>(EMPTY_ANALYSIS);
  const [progress, setProgress] = useState<number>(0);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const activeId = useRef<number>(0);

  // Start the worker while the PDF is still being read, so the first
  // analysis does not also pay for spawning it and loading its bundle.
  useEffect(() => {
    acquireAnalysisWorker();
    return releaseAnalysisWorker;
  }, []);

  useEffect(() => {
    if (!pages.length) {
      setIndex(EMPTY_INDEX);
      setAnalysis(EMPTY_ANALYSIS);
      setProgress(0);
      setIsAnalyzing(false);
      return;
    }

    const id = ++currentRequestId;
    activeId.current = id;
    setIsAnalyzing(true);
    setProgress(5);

    const worker = getWorker();

    if (!worker) {
      // No Worker in this environment: analyse here.
      const result = analyzeInThread(pages, outline);
      if (activeId.current === id) {
        if (result) {
          setIndex(result.index);
          setAnalysis(result.analysis);
          setProgress(100);
        }
        setIsAnalyzing(false);
      }
      return;
    }

    const workerPages: AnalysisWorkerPage[] = pages.map((page) => ({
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
        setAnalysis(data.analysis);
        setIndex(data.index);
        setProgress(100);
        setIsAnalyzing(false);
        cleanup();
      } else if (data.type === "error") {
        // Fall back to in-thread calculation on worker error
        fallBack();
        setProgress(100);
        setIsAnalyzing(false);
        cleanup();
      }
    };

    const handleError = () => {
      if (activeId.current !== id) return;
      fallBack();
      setProgress(100);
      setIsAnalyzing(false);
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
      kind: "analysis",
      pages: workerPages,
      outline: [...outline],
    } satisfies AnalysisRequest);

    return () => {
      cleanup();
    };

    function fallBack(): void {
      const result = analyzeInThread(pages, outline);
      if (!result) return;
      setIndex(result.index);
      setAnalysis(result.analysis);
    }
  }, [pages, outline]);

  return { index, analysis, progress, isAnalyzing };
}
