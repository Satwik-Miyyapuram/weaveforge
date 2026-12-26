"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FigureTarget, Paper, PaperMetadata, ParsedReference, PdfLink, ReaderOutlineItem } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection, formatError } from "@/lib/format-error";
import type { ResolvedReference } from "../../application/parts-2";
import type { MentionHit, ReferenceNotice, PageTextItem } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import type { AnchorBox } from "../reference-popover-layer";
import { useDocumentAnalyzer } from "./use-document-analyzer";

export interface OpenMention {
  hit: MentionHit;
  entry: ParsedReference;
  anchor: AnchorBox | null;
  /** How much the analyzer trusted this citation match (0–1). */
  confidence?: number;
}

export interface UseReaderReferencesInput {
  pageItems: ReadonlyMap<number, readonly PageTextItem[]>;
  pageLinks: ReadonlyMap<number, readonly PdfLink[]>;
  outline: readonly ReaderOutlineItem[];
  /** Falls back to this when the text layer yields no fingerprint. */
  contentHash: string;
  paperId?: string;
  setPage: (pageNumber: number) => void;
  /** Called with a figure target's page and caption offsets, for the flash. */
  onFigureTarget?: (target: FigureTarget) => void;
  /** Looks one reference up; defaults to the container's reference facade. */
  lookup?: (documentKey: string, entry: ParsedReference) => Promise<ResolvedReference>;
}

const containerLookup = (documentKey: string, entry: ParsedReference) =>
  getContainer().readerReferences.resolve(documentKey, entry);

/**
 * Everything the reader needs to link citations: the index built from the
 * text layer, which mention is open, what each reference resolved to, and
 * the popover's actions. The document's own `/Link` annotations go into the
 * index: internal ones are citations, URL ones are the document's to keep.
 */
export function useReaderReferences(input: UseReaderReferencesInput) {
  const { pageItems, pageLinks, outline, contentHash, paperId, setPage, onFigureTarget } = input;
  const lookupRef = useRef(input.lookup ?? containerLookup);
  lookupRef.current = input.lookup ?? containerLookup;

  const referencePages = useMemo(
    () =>
      [...pageItems]
        .map(([pageNumber, items]) => ({ pageNumber, items, links: pageLinks.get(pageNumber) ?? [] }))
        .sort((a, b) => a.pageNumber - b.pageNumber),
    [pageItems, pageLinks],
  );
  const { index, analysis, progress: analysisProgress, isAnalyzing } = useDocumentAnalyzer({
    pages: referencePages,
    outline,
  });

  const documentKey = index.fingerprint || contentHash;
  // A lookup that answers after the document changed must not write into the
  // new document's map; the queue, which runs from timers, reads the current map.
  const documentKeyRef = useRef(documentKey);
  documentKeyRef.current = documentKey;

  const [open, setOpen] = useState<OpenMention | null>(null);
  const [resolutions, setResolutions] = useState<Map<number, ResolvedReference>>(() => new Map());
  const resolutionsRef = useRef(resolutions);
  resolutionsRef.current = resolutions;
  const [linked, setLinked] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<ReferenceNotice | null>(null);
  const inflight = useRef(new Set<number>());
  const queueRef = useRef<ParsedReference[]>([]);
  const queueActiveRef = useRef(false);
  const queueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setResolutions(new Map());
    setOpen(null);
    inflight.current.clear();
    queueRef.current = [];
    queueActiveRef.current = false;
    if (queueTimerRef.current) {
      clearTimeout(queueTimerRef.current);
      queueTimerRef.current = null;
    }
  }, [documentKey]);

  useEffect(() => {
    return () => {
      queueActiveRef.current = false;
      queueRef.current = [];
      if (queueTimerRef.current) {
        clearTimeout(queueTimerRef.current);
        queueTimerRef.current = null;
      }
    };
  }, []);

  const setResolution = useCallback((refIndex: number, value: ResolvedReference) => {
    setResolutions((prev) => {
      const next = new Map(prev);
      next.set(refIndex, value);
      return next;
    });
  }, []);

  /** Look `entry` up for the current document; drop the answer if the document changed. */
  const lookUp = useCallback((action: string, entry: ParsedReference) => {
    const key = documentKeyRef.current;
    const current = () => documentKeyRef.current === key;
    inflight.current.add(entry.index);
    setResolution(entry.index, { status: "pending" });
    let pending: Promise<ResolvedReference>;
    try {
      pending = lookupRef.current(key, entry);
    } catch (err) {
      // A lookup that throws before it returns a promise fails like one that rejects.
      pending = Promise.reject(err);
    }
    return pending
      .then((value) => { if (current()) setResolution(entry.index, value); })
      .catch((err: unknown) => {
        logReferenceFailure(action, entry, err);
        if (current()) setResolution(entry.index, { status: "unresolved" });
      })
      // After a document change the slot, if taken, is the new document's lookup (P2-195).
      .finally(() => { if (current()) inflight.current.delete(entry.index); });
  }, [setResolution]);

  const resolve = useCallback((entry: ParsedReference) => {
    if (inflight.current.has(entry.index)) return;
    void lookUp("Lookup", entry);
  }, [lookUp]);

  const processQueueRef = useRef<() => void>(() => {});
  const processQueue = useCallback(() => {
    if (!queueActiveRef.current) return;
    while (queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      if (resolutionsRef.current.has(next.index) || inflight.current.has(next.index)) {
        continue;
      }
      const startedAt = Date.now();
      const key = documentKeyRef.current;
      void lookUp("Prefetch", next)
        .finally(() => {
          // The document changed: its own queue runs, and must not get a second chain (P2-195).
          if (documentKeyRef.current !== key) return;
          inflight.current.delete(next.index);
          if (queueActiveRef.current && queueRef.current.length > 0) {
            const elapsed = Date.now() - startedAt;
            const waitTime = Math.max(100, 1000 - elapsed);
            queueTimerRef.current = setTimeout(() => {
              queueTimerRef.current = null;
              processQueueRef.current();
            }, waitTime);
          }
        });
      return;
    }
  }, [lookUp]);
  useEffect(() => {
    processQueueRef.current = processQueue;
  }, [processQueue]);

  const startPrefetch = useCallback(() => {
    queueActiveRef.current = true;
    const toQueue = index.references.filter(
      (entry) => !resolutionsRef.current.has(entry.index) && !inflight.current.has(entry.index) && !queueRef.current.some((q) => q.index === entry.index)
    );
    if (toQueue.length > 0) {
      queueRef.current.push(...toQueue);
      if (!queueTimerRef.current && inflight.current.size === 0) {
        processQueue();
      }
    }
  }, [index.references, processQueue]);

  const stopPrefetch = useCallback(() => {
    queueActiveRef.current = false;
    queueRef.current = [];
    if (queueTimerRef.current) {
      clearTimeout(queueTimerRef.current);
      queueTimerRef.current = null;
    }
  }, []);

  const prefetchMention = useCallback((hit: MentionHit) => {
    if (hit.kind === "figure") return;
    const entry = hit.refIndexes.map((i) => index.byIndex.get(i)).find(Boolean);
    if (entry && !resolutions.has(entry.index) && !inflight.current.has(entry.index)) {
      resolve(entry);
    }
  }, [index.byIndex, resolutions, resolve]);

  const openMention = useCallback((hit: MentionHit, anchor: AnchorBox | null) => {
    // `MentionHit.target` is `unknown` in the wrapper; the Rust side sends a FigureTarget.
    const target = hit.target as FigureTarget | undefined;
    if (hit.kind === "figure") {
      if (target) {
        setPage(target.page);
        onFigureTarget?.(target);
      }
      return;
    }
    const existingEntry = hit.refIndexes
      .map((i) => index.byIndex.get(i))
      .find((ref): ref is ParsedReference => Boolean(ref));
    let entry: ParsedReference;
    if (existingEntry) {
      entry = existingEntry;
    } else {
      if (target) {
        setPage(target.page);
        onFigureTarget?.(target);
      }
      let h = 0;
      for (let i = 0; i < hit.key.length; i++) {
        h = (h * 31 + hit.key.charCodeAt(i)) | 0;
      }
      const fallbackIdx = -Math.abs(h || 1);
      const labelText = hit.label?.trim() || "Citation";
      entry = {
        index: fallbackIdx,
        raw: labelText,
        title: labelText,
        authors: [],
        page: target?.page ?? 1,
        x: target?.x ?? 0,
        y: target?.y ?? 0,
      };
    }
    setNotice(null);
    setOpen({ hit, entry, anchor, confidence: hit.confidence });
    const current = resolutions.get(entry.index);
    if (!current || current.status === "pending") resolve(entry);
  }, [index, resolutions, resolve, setPage, onFigureTarget]);

  const close = useCallback(() => { setOpen(null); setNotice(null); }, []);

  /** Look up an entry the popover switched to, unless it already has been. */
  const ensureResolved = useCallback((entry: ParsedReference) => {
    if (!resolutions.has(entry.index)) resolve(entry);
  }, [resolutions, resolve]);

  /** Lazy prefetch bibliography entries with rate limiting */
  const resolveAll = useCallback((enable = true) => {
    if (enable) {
      startPrefetch();
    } else {
      stopPrefetch();
    }
  }, [startPrefetch, stopPrefetch]);

  const facade = () => getContainer().readerReferences;
  const say = useCallback((entry: ParsedReference, text: string) => setNotice({ index: entry.index, text }), []);
  const fail = useCallback((action: string, entry: ParsedReference) => (err: unknown) => {
    logReferenceFailure(action, entry, err);
    say(entry, formatError(err));
  }, [say]);

  const markInLibrary = useCallback((entry: ParsedReference, paper: Paper) => {
    setResolutions((prev) => {
      const next = new Map(prev);
      const current = prev.get(entry.index);
      next.set(entry.index, current?.status === "resolved"
        ? { ...current, inLibrary: paper }
        : { status: "resolved", metadata: { title: paper.title, authors: paper.authors, year: paper.year, venue: paper.venue, doi: paper.doi }, inLibrary: paper, sourceId: "library" });
      return next;
    });
  }, []);

  // Reference numbers belong to one document: an answer that lands after the
  // reader moved on must not mark or label the next document's entry (P2-196).
  const actions = useMemo(() => {
    const onThisDocument = () => {
      const key = documentKeyRef.current;
      return <A extends unknown[]>(fn: (...args: A) => void) =>
        (...args: A) => { if (documentKeyRef.current === key) fn(...args); };
    };
    return {
      addManually: (entry: ParsedReference) => {
        const here = onThisDocument();
        return facade().actions.addManually(entry)
          .then(here(({ paper, created }: { paper: Paper; created: boolean }) => { markInLibrary(entry, paper); say(entry, readyCore().addedNotice(created)); }))
          .catch(here(fail("Add manually", entry)));
      },
      // `metadata` is the record the popover showed; adding it skips a second
      // search that could find a different paper.
      addToLibrary: (entry: ParsedReference, metadata?: PaperMetadata) => {
        const here = onThisDocument();
        return facade().actions.addToLibrary(entry, metadata)
          .then(here(({ paper, created }: { paper: Paper; created: boolean }) => { markInLibrary(entry, paper); say(entry, readyCore().addedNotice(created)); }))
          .catch(here(fail("Add to library", entry)));
      },
      linkPapers: (entry: ParsedReference, citedId: string) => {
        if (!paperId) return Promise.resolve();
        const here = onThisDocument();
        return facade().actions.linkPapers(paperId, citedId)
          .then(here(() => { setLinked((prev) => new Set(prev).add(citedId)); say(entry, "Linked"); }))
          .catch(here(fail("Link papers", entry)));
      },
      cite: (resolution: ResolvedReference, entry: ParsedReference) => {
        const text = resolution.status === "resolved"
          ? [resolution.metadata.authors?.join(", "), resolution.metadata.year ? `(${resolution.metadata.year})` : "", resolution.metadata.title, resolution.metadata.venue, resolution.metadata.doi ? `https://doi.org/${resolution.metadata.doi}` : ""].filter(Boolean).join(". ").replace(/\.\./g, ".")
          : entry.raw;
        const here = onThisDocument();
        return navigator.clipboard?.writeText(text).then(here(() => say(entry, "Citation copied"))).catch(here(fail("Cite", entry))) ?? Promise.resolve();
      },
      jumpToEntry: (entry: ParsedReference) => {
        // The entry carries its first line's position; landing on the page
        // alone leaves the reader hunting through a two-column bibliography.
        // The target scroll is the only scroll: setting the page as well queues
        // a scroll to the page top that overrides it, and the page tracker
        // follows the scroll on its own.
        setOpen(null);
        if (onFigureTarget) onFigureTarget({ page: entry.page, x: entry.x, y: entry.y });
        else setPage(entry.page);
      },
    };
  }, [markInLibrary, say, fail, paperId, setPage, onFigureTarget]);

  return {
    index,
    /** The structured document analysis: sections, entries, citations, figures. */
    analysis,
    open,
    openMention,
    close,
    ensureResolved,
    resolutions,
    resolveAll,
    startPrefetch,
    stopPrefetch,
    prefetchMention,
    linked,
    notice,
    actions,
    analysisProgress,
    isAnalyzing,
  };
}

/** Every popover failure goes to the app log, with the entry it was about. */
function logReferenceFailure(action: string, entry: ParsedReference, err: unknown): void {
  logToApp({
    level: "warn",
    source: "reader.references",
    message: `${action} failed for ${entry.label ?? `reference ${entry.index}`}`,
    detail: [entry.title ?? entry.raw, err instanceof Error ? (err.stack ?? describeRejection(err)) : describeRejection(err)].join("\n"),
  });
}
