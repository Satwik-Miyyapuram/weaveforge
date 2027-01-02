"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, type OutlineTextItem, type PdfLink } from "@weaveforge/core";
import type { DocumentPageText, ReaderContainerSize, ReaderPageSize, PageTextItem, PageTextGeometry } from "@weaveforge/wasm";
import { clearTextLayerBuilt, createPdfTextLayer, markTextLayerBuilt, measurePdfLinks, rescaleTextLayer } from "./pdf-text-layer";
import { idle } from "./pdf-page-window";
import { useContainerSize } from "./container-resize";
import { canvasSize } from "./canvas-size";
import { loadPdfium, openPdfiumDocument, paintPdfiumPage, type PdfiumDocument } from "@/lib/pdfium";
import { pageViewport } from "@/lib/pdf-viewport";
import { clearPageBitmap, showPageBitmap } from "./page-bitmap";
import { measureQueuedLinks, type QueuedLinks } from "./link-measure-queue";
import { pageTextItems } from "./text-content-cache";
import { outlineOffThread } from "./use-document-analyzer";

import { getContainer } from "@/bootstrap";
import { readyCore } from "@/lib/rust-core";
import { perfEnd, perfStart } from "@/lib/parts-2";
import { savePdfTextDurably } from "@/features/search/application/parts-1";
import { storedPdfTextMatches } from "@/features/search/infrastructure/parts-2";
import { readStoredPdfBytes } from "../../application/parts-3";
import { pdfObjectUrlBytes, pdfProxyNeedsToken } from "../../application/parts";
import { useReaderViewport, type ReaderViewportApi } from "../use-reader-viewport";
import type { ReaderOutlineItem } from "../reader-outline";
import type { JumpState, PdfReaderProps, TextItemGeometry } from "./types";
import { buildPageText } from "./pdf-document";
import { relayPath } from "@/lib/parts";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useHeldWhileHidden } from "@/lib/hooks/use-released-while-hidden";
import { usePaneTabShown } from "@/lib/hooks/use-pane-focused";
import { useReadingPlace } from "./use-reading-place";

export interface PdfRenderingDeps {
  url: string;
  originalUrl: PdfReaderProps["originalUrl"];
  /** Present when the reader was opened at a cited passage. */
  locus: PdfReaderProps["locus"];
  paperId: string | undefined;
  paperTitle: string;
  contentHash: string;
  /** 1-based page the reader was opened at, if any. */
  initialPage: number;
  onSourceFailure: PdfReaderProps["onSourceFailure"];
  setJump: (state: JumpState) => void;
  /**
   * How much of the container's width a page may take when fitting: 1, or
   * 0.5 while the pen's writing margin sits beside every page.
   */
  pageShare?: number;
}

export interface PdfRendering {
  /** Scroll host; pages are queried out of it by their `data-page`. */
  containerRef: React.RefObject<HTMLDivElement | null>;
  pdf: PdfiumDocument | null;
  numPages: number;
  pageSize: ReaderPageSize | null;
  containerSize: ReaderContainerSize | null;
  pageTexts: DocumentPageText[];
  /**
   * Text runs of every page, indexed by page number, once extraction is done.
   * Unlike `pageGeometries` this covers pages that have not been rendered, so
   * the citation index can be built for the whole document; once analysis
   * settles, `releasePageItems()` empties these arrays so large PDFs do not
   * retain every page's runs for the session.
   */
  pageItems: Map<number, TextItemGeometry[]>;
  /** True once full-document text extraction has finished for the open PDF. */
  extractionDone: boolean;
  /** True once `/Link` rect measurement has finished (or when there were no links). */
  linksMeasured: boolean;
  /** Releases the full-document `TextItemGeometry[]` arrays once analysis is done. */
  releasePageItems: () => void;
  /** The document's own `/Link` annotations, by 1-based page, destinations resolved. */
  pageLinks: Map<number, PdfLink[]>;
  /** One page's text runs (1-based), read by PDFium; none when it would not open the PDF. */
  pageTextItemsFor: (pageNumber: number) => Promise<TextItemGeometry[]>;
  outline: ReaderOutlineItem[];
  error: string | null;
  /** The url actually handed to pdf.js, or null when it was refused. */
  safeUrl: string | null;
  /** Where "open the original" points, which is not always what we render. */
  openUrl: string | null;
  /** Text geometry per rendered page, for anchoring selections and ink. */
  pageGeometries: { current: Map<number, PageTextGeometry> };
  /** Set while the page observer is moving the page, to suppress a scroll. */
  suppressPageScroll: { current: boolean };
  /** Zoom, rotation and current page. Owned here because the page size it
   * fits to is measured by the same render pass it drives. */
  viewport: ReaderViewportApi;
  renderPage: (pageNumber: number) => Promise<void>;
  evictPage: (pageNumber: number) => void;
  /** Frees a page's bitmap and keeps its text layer. */
  evictCanvas: (pageNumber: number) => void;
  clearHighlights: () => void;
  pendingLocus: { current: PdfReaderProps["locus"] };
}

/**
 * The PDFium side of the reader: open the document, draw a page, keep the text
 * geometry the rest of the reader anchors to.
 *
 * It is one hook rather than several because these parts share mutable state
 * that has to move together — a document change, a zoom or a rotation all
 * invalidate the same caches, and a render task still running against the old
 * generation has to be dropped rather than allowed to paint over the new one.
 * Splitting them would mean publishing those refs to be co-ordinated from
 * outside, which is how they would fall out of step.
 */

/** Empties each page's retained text-item array in place without replacing the Map identity. */
export function releaseRetainedPageItems(pageItems: Map<number, TextItemGeometry[]>): void {
  for (const items of pageItems.values()) {
    items.length = 0;
  }
}

/** Yields one macrotask so a page raster never chains into the observer or the previous page's frame. */
const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export function usePdfRendering({
  url,
  originalUrl,
  locus,
  paperId,
  paperTitle,
  contentHash,
  initialPage,
  onSourceFailure,
  setJump,
  pageShare = 1,
}: PdfRenderingDeps): PdfRendering {
  const containerRef = useRef<HTMLDivElement>(null);
  // The reader stays mounted behind other screens and tabs. Hidden, it drops
  // its bitmaps at once; behind another screen it also drops the document
  // after a while (see the open effect), so a quick hop
  // away does not reopen the file.
  const tabShown = usePaneTabShown();
  const onShow = useScreenActive() && tabShown;
  const keepDoc = useHeldWhileHidden(15_000, onShow);
  // Survives the release: a cited locus not yet reached.
  const pendingLocus = useRef(locus);
  const [pdf, setPdf] = useState<PdfiumDocument | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<ReaderPageSize | null>(null);
  const [pageTexts, setPageTexts] = useState<DocumentPageText[]>([]);
  const [pageItems, setPageItems] = useState<Map<number, TextItemGeometry[]>>(() => new Map());
  const [extractionDone, setExtractionDone] = useState(false);
  const [linksMeasured, setLinksMeasured] = useState(false);
  const [pageLinks, setPageLinks] = useState<Map<number, PdfLink[]>>(() => new Map());
  const [outline, setOutline] = useState<ReaderOutlineItem[]>([]);
  const pageItemsRef = useRef(pageItems);
  pageItemsRef.current = pageItems;
  const releasePageItems = useCallback(() => {
    releaseRetainedPageItems(pageItemsRef.current);
  }, []);
  const pageGeometries = useRef(new Map<number, PageTextGeometry>());
  const suppressPageScroll = useRef(false);
  const renderedPages = useRef(new Set<number>());
  const renderingPages = useRef(new Map<number, Promise<void>>());
  const paintedPages = useRef(new Set<number>());
  /** Each page's text layer, so a re-render can drop the last one. */
  const textLayers = useRef(new Map<number, HTMLElement[]>());
  const evicted = useRef(new Map<number, number>());
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scratchQueue = useRef<Promise<void>>(Promise.resolve());
  const renderGeneration = useRef(0);

  // The viewport fits to the page size this hook measures, and the render
  // scale it produces is what the next render pass draws at. Reading it from
  // outside would make the two mutually dependent.
  const containerSize = useContainerSize(containerRef, pdf, pageShare);
  const viewport = useReaderViewport({ initialPage, pageSize, containerSize, numPages });
  const scale = viewport.renderScale;
  const rotation = viewport.rotation;

const safeUrl = (() => {
  if (relayPath(url).startsWith("/api/pdf-proxy?")) {
    const original = readyCore().originalUrlFromProxy(relayPath(url), url);
    return original && readyCore().isAllowedPdfProxyUrl(original) ? url : null;
  }
  // Bytes this app already cached and materialised — see isReaderObjectUrl.
  if (readyCore().isReaderObjectUrl(url, typeof location === "undefined" ? undefined : location.origin)) return url;
  // The same bytes, still in the store: the desktop reader takes them as data.
  if (readyCore().isCachePdfUrl(url)) return url;
  return readyCore().sanitizePdfUrl(url);
})();
const openUrl = (() => {
  const direct = readyCore().sanitizePdfUrl(originalUrl);
  if (direct) return direct;
  const fromProxy = readyCore().originalUrlFromProxy(relayPath(url), url);
  if (fromProxy && readyCore().isAllowedPdfProxyUrl(fromProxy)) return fromProxy;
  return readyCore().sanitizePdfUrl(url);
})();

  const evictCanvas = useCallback((pageNumber: number) => {
    renderedPages.current.delete(pageNumber);
    renderingPages.current.delete(pageNumber);
    paintedPages.current.delete(pageNumber);
    evicted.current.set(pageNumber, (evicted.current.get(pageNumber) ?? 0) + 1);

    const host = containerRef.current?.querySelector<HTMLElement>(`[data-page="${pageNumber}"]`);
    if (host) {
      const img = host.querySelector<HTMLImageElement>("img.pdf-reader-bitmap");
      if (img) clearPageBitmap(img);
      const textLayer = host.querySelector<HTMLElement>(".pdf-reader-textlayer");
      if (textLayer) clearTextLayerBuilt(textLayer);
      textLayer?.replaceChildren();
    }
  }, []);

  const evictPage = useCallback((pageNumber: number) => {
    evictCanvas(pageNumber);
    textLayers.current.delete(pageNumber);
    // Drop the page's text item array while preserving pageWidth/pageHeight for layout sizing.
    const existing = pageGeometries.current.get(pageNumber);
    if (existing && existing.items.length > 0) {
      pageGeometries.current.set(pageNumber, { ...existing, items: [] });
    }
    const textLayer = containerRef.current?.querySelector<HTMLElement>(`[data-page="${pageNumber}"] .pdf-reader-textlayer`);
    if (textLayer) {
      clearTextLayerBuilt(textLayer);
      textLayer.replaceChildren();
    }
  }, [evictCanvas]);

useEffect(() => {
  // Released: nothing is open (the cleanup of the last show closed it).
  if (!keepDoc) return;
  let cancelled = false;
  const controller = new AbortController();
  let doc: PdfiumDocument | null = null;
  renderGeneration.current += 1;
  renderedPages.current.clear();
  renderingPages.current.clear();
  paintedPages.current.clear();
  evicted.current.clear();
  // Page geometry is per-document. Keeping the previous document's items
  // would let a selection on a not-yet-rendered page build an anchor from
  // the *old* paper's text. The route remounts on url change, so this is
  // belt-and-braces — but the component must honour its own url prop.
  pageGeometries.current.clear();
  // A pending "the observer moved the page, do not scroll" flag must not
  // survive into the next document and swallow its first deliberate jump.
  suppressPageScroll.current = false;
  textLayers.current.clear();
  setError(null);
  setPdf(null);
  setNumPages(0);
  setPageSize(null);
  setPageTexts([]);
  releaseRetainedPageItems(pageItemsRef.current);
  setPageItems(new Map());
  setExtractionDone(false);
  setLinksMeasured(false);
  setPageLinks(new Map());
  setOutline([]);
  setJump({ status: pendingLocus.current ? "searching" : "idle" });

  if (!safeUrl) {
    setError("That PDF link is not allowed — only https URLs can be opened.");
    return;
  }

  void (async () => {
    try {
      const httpHeaders: Record<string, string> = {};
      if (relayPath(safeUrl).startsWith("/api/pdf-proxy?") && pdfProxyNeedsToken()) {
        const accessToken = await getContainer().auth.auth.getAccessToken();
        if (!accessToken) {
          if (!cancelled) setError("Sign in to open this PDF in the reader.");
          return;
        }
        httpHeaders.Authorization = `Bearer ${accessToken}`;
      }
      let bytes: Uint8Array;
      if (readyCore().isCachePdfUrl(safeUrl)) {
        const stored = await readStoredPdfBytes(safeUrl);
        if (!stored) throw new Error("The stored copy of this PDF is missing.");
        bytes = new Uint8Array(stored);
      } else {
        // The desktop app cannot fetch a blob: URL; take the bytes behind it when this page made it.
        const objectBytes = await pdfObjectUrlBytes(safeUrl);
        if (objectBytes) {
          bytes = objectBytes;
        } else {
          const res = await fetch(safeUrl, { headers: httpHeaders, signal: controller.signal });
          if (!res.ok) throw new Error(`This PDF could not be fetched (${res.status}).`);
          bytes = new Uint8Array(await res.arrayBuffer());
        }
      }
      if (cancelled) return;
      const m = await loadPdfium();
      if (cancelled) return;
      const opened = openPdfiumDocument(m, bytes);
      if (!opened) throw new Error("This file could not be opened as a PDF.");
      if (cancelled) {
        opened.close();
        return;
      }
      doc = opened;
      const base = pageViewport(opened.pageBox(0).view, { scale: 1, rotation: 0 });
      setPageSize({ width: base.width, height: base.height });
      setPdf(opened);
      setNumPages(opened.pageCount());

      let bookmarks: ReaderOutlineItem[] = [];
      try {
        bookmarks = opened.outline();
      } catch {
        bookmarks = [];
      }
      if (bookmarks.length > 0) setOutline(bookmarks);
      const needsDetectedOutline = bookmarks.length === 0;

      // Extract text for search + outline (best-effort; never blocks rendering).
      void (async () => {
        const texts: DocumentPageText[] = [];
        const outlinePages: OutlineTextItem[][] = [];
        const itemsByPage = new Map<number, TextItemGeometry[]>();
        const unmeasuredLinks = new Map<number, PdfLink[]>();
        // Not the page or its text content: those are fetched again at measure time (§link-measure-queue).
        const linksToMeasure: QueuedLinks<TextItemGeometry>[] = [];
        try {
          const extractPage = async (n: number) => {
            // Read directly from PDFium rather than the 8-page visible LRU cache so
            // background extraction does not evict visible pages and its arrays remain
            // private (safe to empty in place once document analysis finishes).
            const items = opened.pageTextItems(n - 1);
            texts[n - 1] = { pageIndex: n - 1, text: buildPageText(items).text };
            itemsByPage.set(n, items);
            // The document's own links, two ways. A URL link is left to the
            // document (its rect defers ours). An internal `/Dest` link is
            // what hyperref writes over every `[13]` on an arXiv PDF, naming
            // the entry it cites, so its destination is resolved here to a
            // page and point and becomes the citation itself — exact where a
            // regex over the text layer guesses. Its name comes too:
            // `cite.kingma2014` says what the link is even when the point it
            // resolves to lands nowhere in the list.
            try {
              const found = opened.pageLinks(n - 1);
              if (found.length && !cancelled) {
                unmeasuredLinks.set(n, found);
                linksToMeasure.push({ pageNumber: n, items, found });
              }
            } catch {
              /* a page whose annotations will not load simply has none */
            }
            if (needsDetectedOutline) {
              const ab = new Float64Array(items.length * 2);
              for (let i = 0; i < items.length; i++) {
                const t = items[i]!.transform;
                ab[i * 2] = t[0] ?? 0;
                ab[i * 2 + 1] = t[1] ?? 0;
              }
              const rotated = readyCore().rotatedTextFlags(ab);
              outlinePages[n - 1] = items.map((item, i) => ({
                str: item.str,
                fontSize: Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0),
                fontName: item.fontName,
                x: item.transform[4] ?? 0,
                y: item.transform[5] ?? 0,
                page: n,
                ...(rotated[i] ? { rotated: true } : {}),
              }));
            }
          };

          const cancelSignal = { get cancelled() { return cancelled; } };
          // One page per idle slice (PDFium extraction is synchronous on the main thread),
          // yielding first so the initial visible page paints before background extraction starts.
          for (let pageNum = 1; pageNum <= opened.pageCount() && !cancelled; pageNum++) {
            await idle(cancelSignal);
            if (cancelled) return;
            await extractPage(pageNum);
          }
          for (let n = 1; n <= opened.pageCount(); n++) {
            texts[n - 1] ??= { pageIndex: n - 1, text: "" };
            if (needsDetectedOutline) outlinePages[n - 1] ??= [];
          }
          if (cancelled) return;

          setPageLinks(new Map(unmeasuredLinks));

          if (needsDetectedOutline) {
            await idle(cancelSignal);
            if (cancelled) return;

            let detected: ReaderOutlineItem[] = [];
            try {
              detected = await outlineOffThread(outlinePages);
            } finally {
              // The outline is built; its per-page copies of every text item are not needed again.
              outlinePages.length = 0;
            }
            if (cancelled) return;
            setOutline(detected);
          }
          setPageTexts(texts);
          setPageItems(itemsByPage);
          setExtractionDone(true);

          const hasLinksToMeasure = linksToMeasure.length > 0;
          if (!hasLinksToMeasure) {
            unmeasuredLinks.clear();
            setLinksMeasured(true);
          }

          // Keep the text so this document stays searchable after the reader
          // closes. Piggybacks on the pass above — no extra fetch or parse.
          // A reopen extracts the same text: then the save and the reindex are skipped.
          const projectId = getContainer().projects.context.projectId;
          const source = paperId
            ? { paperId, title: paperTitle ?? "PDF", pages: texts, extractedAt: new Date().toISOString() }
            : null;
          if (source && !(await storedPdfTextMatches(projectId, source))) {
            if (cancelled) return;
            void savePdfTextDurably(projectId, source);
            await idle(cancelSignal);
            if (cancelled) return;
            // Findable now rather than after a reload: index in slices so
            // tokenizing whole PDFs yields rather than stalling the UI.
            const indexStart = perfStart();
            await getContainer().search.indexPdfInSlices(source, () => idle(), undefined, () => cancelled);
            perfEnd("pdf:index", indexStart);
            if (cancelled) return;
          }

          if (hasLinksToMeasure) {
            const measured = await measureQueuedLinks(linksToMeasure, {
              pause: () => idle(cancelSignal),
              load: async (n) => pageViewport(opened.pageBox(n - 1).view, { scale: 1, rotation: 0 }),
              measure: async (viewport, items, found) => {
                const measureStart = perfStart();
                const links = measurePdfLinks(items, viewport, found);
                perfEnd("pdf:measure-links", measureStart);
                return links;
              },
              isCancelled: () => cancelled,
            });
            if (measured && measured.size > 0 && !cancelled) {
              setPageLinks(new Map([...unmeasuredLinks, ...measured]));
            }
            unmeasuredLinks.clear();
            if (!cancelled) setLinksMeasured(true);
          }
        } catch {
          if (!cancelled) {
            setPageTexts([]);
            setExtractionDone(true);
            setLinksMeasured(true);
          }
        } finally {
          outlinePages.length = 0;
          linksToMeasure.length = 0;
          unmeasuredLinks.clear();
          if (cancelled) {
            releaseRetainedPageItems(itemsByPage);
            itemsByPage.clear();
          }
        }
      })();
    } catch (err) {
      if (cancelled || (err instanceof DOMException && err.name === "AbortError")) return;
      // A cached copy that will not open is recoverable: the screen can drop
      // it and refetch from the network. Offer that before showing an error,
      // so a bad cache entry is not a dead end.
      if ((readyCore().isReaderObjectUrl(safeUrl, typeof location === "undefined" ? undefined : location.origin) || readyCore().isCachePdfUrl(safeUrl)) && onSourceFailure) {
        onSourceFailure(safeUrl);
        return;
      }
      setError(errorMessage(err, "Could not load this PDF in the app."));
    }
  })();
  const painted = paintedPages.current;
  const layers = textLayers.current;
  const geometries = pageGeometries.current;
  return () => {
    cancelled = true;
    controller.abort();
    // Pages whose bitmap went but whose text layer stayed are held too.
    const held = new Set([...painted, ...layers.keys()]);
    layers.clear();
    // Unmount or a long hide releases the document, its bitmaps, and parsed page state.
    setPdf(null);
    geometries.clear();
    setPageTexts([]);
    releaseRetainedPageItems(pageItemsRef.current);
    setPageItems(new Map());
    setExtractionDone(false);
    setLinksMeasured(false);
    setPageLinks(new Map());
    setOutline([]);
    for (const page of held) evictPage(page);
    if (scratchCanvasRef.current) {
      scratchCanvasRef.current.width = 0;
      scratchCanvasRef.current.height = 0;
    }
    doc?.close();
  };
  // locus intentionally omitted — jump effect owns locus changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [safeUrl, keepDoc]);

useEffect(() => {
  pendingLocus.current = locus;
}, [locus]);

useReadingPlace({ containerRef, screenActive: onShow, safeUrl, pdf, pendingLocus });

const clearHighlights = useCallback(() => {
  containerRef.current?.querySelectorAll(".pdf-reader-hl").forEach((el) => el.remove());
}, []);

useEffect(() => {
  renderGeneration.current += 1;
  renderedPages.current.clear();
  renderingPages.current.clear();
  textLayers.current.clear();
  clearHighlights();
}, [scale, rotation, clearHighlights]);

  const pageTextItemsFor = useCallback(
    async (pageNumber: number) => (pdf ? pageTextItems(pdf, pageNumber) : []),
    [pdf],
  );

  const renderPage = useCallback(
    async (pageNumber: number) => {
      if (!pdf || renderedPages.current.has(pageNumber)) return;
      const inflight = renderingPages.current.get(pageNumber);
      if (inflight) {
        await inflight;
        if (renderedPages.current.has(pageNumber) || !pdf) return;
      }
      const generation = renderGeneration.current;
      const startEvictedToken = evicted.current.get(pageNumber) ?? 0;
      const isStale = () =>
        generation !== renderGeneration.current ||
        (evicted.current.get(pageNumber) ?? 0) !== startEvictedToken;

      let work!: Promise<void>;
      work = (async () => {
        try {
          // Paint offscreen, one page at a time; the img keeps its old picture
          // until the new one is in, so a zoom or turn does not flash white.
          const prevScratch = scratchQueue.current;
          let releaseScratch: () => void = () => {};
          scratchQueue.current = new Promise<void>((resolve) => {
            releaseScratch = resolve;
          });
          await prevScratch;
          let renderStart: number | null = null;
          let shown: Promise<boolean> | null = null;
          let host: HTMLDivElement | null = null;
          let box: ReturnType<PdfiumDocument["pageBox"]> | null = null;
          let viewport: ReturnType<typeof pageViewport> | null = null;
          try {
            if (isStale()) return;
            await yieldToBrowser();
            if (isStale()) return;
            host = containerRef.current?.querySelector<HTMLDivElement>(
              `[data-page="${pageNumber}"]`,
            ) ?? null;
            if (!host) return;
            box = pdf.pageBox(pageNumber - 1);
            // The reader's `rotation` replaces the page's /Rotate; PDFium adds to it.
            const degrees = rotation - box.rotate;
            viewport = pageViewport(box.view, { scale, rotation });
            const img = host.querySelector<HTMLImageElement>("img.pdf-reader-bitmap");
            if (!img) return;
            const size = canvasSize(viewport.width, viewport.height, window.devicePixelRatio || 1);
            const ratio = size.pixelWidth / size.cssWidth || 1;
            const pageBox = host.querySelector<HTMLElement>(".pdf-reader-page") ?? host;
            pageBox.style.width = `${size.cssWidth}px`;
            pageBox.style.height = `${size.cssHeight}px`;

            renderStart = perfStart();
            if (!scratchCanvasRef.current) {
              scratchCanvasRef.current = document.createElement("canvas");
            }
            const scratch = scratchCanvasRef.current;
            scratch.width = size.pixelWidth;
            scratch.height = size.pixelHeight;
            const scratchCtx = scratch.getContext("2d");
            if (!scratchCtx) return;
            scratchCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
            paintPdfiumPage(pdf, scratchCtx, pageNumber - 1, size.pixelWidth, size.pixelHeight, degrees);
            if (isStale()) return;
            // toBlob copies the bitmap at the call, so the scratch is free right after.
            shown = showPageBitmap(img, scratch, size.cssWidth, size.cssHeight, isStale);
          } finally {
            if (scratchCanvasRef.current) {
              scratchCanvasRef.current.width = 0;
              scratchCanvasRef.current.height = 0;
            }
            releaseScratch();
          }
          if (!shown || !host || !box || !viewport || !(await shown)) return;
          paintedPages.current.add(pageNumber);
          perfEnd("pdf:page-render", renderStart, pageNumber);

          // Text layout waits for an idle slot so it never lands in the same frame as a paint.
          await idle();
          if (isStale()) return;

          const textStart = perfStart();
          let textLayer = host.querySelector<HTMLDivElement>(".pdf-reader-textlayer");
          if (!textLayer) {
            textLayer = document.createElement("div");
            textLayer.className = "pdf-reader-textlayer";
            host.appendChild(textLayer);
          }
          // A zoom moves the finished layer instead of measuring every glyph again.
          const geometry = pageGeometries.current.get(pageNumber);
          if (
            textLayers.current.has(pageNumber) &&
            geometry &&
            geometry.items.length > 0 &&
            geometry.contentHash === (contentHash || undefined) &&
            rescaleTextLayer(textLayer, rotation, viewport.scale)
          ) {
            renderedPages.current.add(pageNumber);
            return;
          }
          clearTextLayerBuilt(textLayer);
          textLayers.current.delete(pageNumber);
          textLayer.replaceChildren();
          const geometryItems: PageTextItem[] = pageTextItems(pdf, pageNumber);
          // Another render of this page may have filled the layer while this one
          // waited; without this both sets of words stack in it and a selection
          // jumps between the copies.
          textLayer.replaceChildren();
          const spans = createPdfTextLayer(textLayer, geometryItems, viewport);
          textLayers.current.set(pageNumber, spans);
          // Selection and citation decoration key on the item index.
          spans.forEach((span, index) => span.setAttribute("data-item-index", String(index)));
          markTextLayerBuilt(textLayer, rotation);
          perfEnd("pdf:text-layer", textStart, pageNumber);
          const base = pageViewport(box.view, { scale: 1, rotation: 0 });
          pageGeometries.current.set(pageNumber, {
            pageIndex: pageNumber - 1,
            pageWidth: base.width,
            pageHeight: base.height,
            items: geometryItems,
            ...(contentHash ? { contentHash } : {}),
          });
          renderedPages.current.add(pageNumber);
        } catch {
          /* a failed / cancelled page must not break the rest of the document */
        } finally {
          if (renderingPages.current.get(pageNumber) === work) {
            renderingPages.current.delete(pageNumber);
          }
        }
      })();
      renderingPages.current.set(pageNumber, work);
      await work;
    },
    [pdf, scale, rotation, contentHash],
  );
  return {
    viewport,
    containerRef,
    pdf,
    numPages,
    pageSize,
    containerSize,
    pageTexts,
    pageItems,
    extractionDone,
    linksMeasured,
    releasePageItems,
    pageLinks,
    pageTextItemsFor,
    outline,
    error,
    safeUrl,
    openUrl,
    pageGeometries,
    suppressPageScroll,
    renderPage,
    evictPage,
    evictCanvas,
    clearHighlights,
    pendingLocus,
  };
}
