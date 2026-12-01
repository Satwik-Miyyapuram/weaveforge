"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, type OutlineTextItem, type PdfLink } from "@weaveforge/core";
import type { DocumentPageText, ReaderContainerSize, ReaderPageSize, PageTextItem, PageTextGeometry } from "@weaveforge/wasm";
import type { TextLayer } from "pdfjs-dist";
import { clearTextLayerBuilt, createPdfTextLayer, markTextLayerBuilt, measurePdfLinks, rescaleTextLayer } from "./pdf-text-layer";
import { idle } from "./pdf-page-window";
import { useContainerSize } from "./container-resize";
import { canvasSize } from "./canvas-size";
import { holdPageProxy } from "./page-proxy";
import { loadPdfium, openPdfiumDocument, paintPdfiumPage, readPdfEngine, type PdfiumDocument } from "./pdfium-raster";

import { getContainer } from "@/bootstrap";
import { readyCore } from "@/lib/rust-core";
import { perfEnd, perfStart } from "@/lib/parts-2";
import { savePdfTextDurably } from "@/features/search/application/parts-1";
import { storedPdfTextMatches } from "@/features/search/infrastructure/parts-2";
import { readStoredPdfBytes } from "../../application/parts-3";
import { pdfObjectUrlBytes, pdfProxyNeedsToken } from "../../application/parts";
import { useReaderViewport, type ReaderViewportApi } from "../use-reader-viewport";
import type { ReaderOutlineItem } from "../reader-outline";
import type { JumpState, PdfDocument, PdfLib, PdfReaderProps, RenderTask, TextItemGeometry } from "./types";
import {
  buildPageText,
  loadPdfLib,
  mapOutline,
  textItemsFromContent,
} from "./pdf-document";
import { relayPath } from "@/lib/parts";
import { openPdfDocument } from "@/lib/pdf-worker";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { scrollDeltaForAnchor, topPageAnchor } from "./scroll-anchor";

/** Frames the reading-place restore waits for the page boxes before giving up (~1 s). */
const RESTORE_MAX_FRAMES = 60;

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
  pdf: PdfDocument | null;
  numPages: number;
  pageSize: ReaderPageSize | null;
  containerSize: ReaderContainerSize | null;
  pageTexts: DocumentPageText[];
  /**
   * Text runs of every page, indexed by page number, once extraction is done.
   * Unlike `pageGeometries` this covers pages that have not been rendered, so
   * the citation index and its overlay can be built for the whole document.
   */
  pageItems: Map<number, TextItemGeometry[]>;
  /** Rects of the document's own `/Link` annotations per page, PDF user space. */
  /** The document's own `/Link` annotations, by 1-based page, destinations resolved. */
  pageLinks: Map<number, PdfLink[]>;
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
  clearHighlights: () => void;
  pendingLocus: { current: PdfReaderProps["locus"] };
}

/**
 * The pdf.js side of the reader: open the document, draw a page, keep the text
 * geometry the rest of the reader anchors to.
 *
 * It is one hook rather than several because these parts share mutable state
 * that has to move together — a document change, a zoom or a rotation all
 * invalidate the same caches, and a render task still running against the old
 * generation has to be cancelled rather than allowed to paint over the new one.
 * Splitting them would mean publishing those refs to be co-ordinated from
 * outside, which is how they would fall out of step.
 */
/**
 * A pdf.js destination — a name to look up, or an explicit array — as a
 * 1-based page and the point it names when it is `/XYZ` (the only kind that
 * carries one). Anything unresolvable is `null`.
 */
async function resolveDestination(
  doc: PdfDocument,
  dest: unknown,
): Promise<{ page: number; x?: number; y?: number } | null> {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const [ref, kind, x, y] = explicit as [unknown, { name?: string } | undefined, unknown, unknown];
    const page =
      typeof ref === "number" ? ref + 1 : ref && typeof ref === "object" ? (await doc.getPageIndex(ref as never)) + 1 : null;
    if (!page) return null;
    if (kind?.name === "XYZ") {
      return {
        page,
        ...(typeof x === "number" ? { x } : {}),
        ...(typeof y === "number" ? { y } : {}),
      };
    }
    return { page };
  } catch {
    return null;
  }
}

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
  // The reader stays mounted behind other screens; while it is hidden the
  // document is released (see the open effect) and reopened on show.
  const screenActive = useScreenActive();
  // Survives the release: a cited locus not yet reached, and where the person was reading.
  const pendingLocus = useRef(locus);
  const scrollAnchor = useRef<{ url: string; page: number; offset: number } | null>(null);
  const [pdf, setPdf] = useState<PdfDocument | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pageSize, setPageSize] = useState<ReaderPageSize | null>(null);
  const [pageTexts, setPageTexts] = useState<DocumentPageText[]>([]);
  const [pageItems, setPageItems] = useState<Map<number, TextItemGeometry[]>>(() => new Map());
  const [pageLinks, setPageLinks] = useState<Map<number, PdfLink[]>>(() => new Map());
  const [outline, setOutline] = useState<ReaderOutlineItem[]>([]);
  const pageGeometries = useRef(new Map<number, PageTextGeometry>());
  const suppressPageScroll = useRef(false);
  const renderedPages = useRef(new Set<number>());
  const renderingPages = useRef(new Map<number, Promise<void>>());
  const paintedPages = useRef(new Set<number>());
  const renderTasks = useRef(new Map<number, RenderTask>());
  /** Each page's pdf.js text layer, so a re-render can cancel the last one. */
  const textLayers = useRef(new Map<number, TextLayer>());
  const evicted = useRef(new Map<number, number>());
  const pageProxies = useRef(new Map<number, Awaited<ReturnType<PdfDocument["getPage"]>>>());
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // Resolves to the PDFium copy of `pdf` when readPdfEngine() picks PDFium, else null (pdf.js paints).
  const pdfiumReady = useRef<Promise<PdfiumDocument | null>>(Promise.resolve(null));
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

const cancelRenderTasks = useCallback(() => {
  for (const task of renderTasks.current.values()) {
    try {
      task.cancel();
    } catch {
      /* ignore */
    }
  }
  renderTasks.current.clear();
  for (const layer of textLayers.current.values()) layer.cancel();
  textLayers.current.clear();
}, []);

useEffect(() => {
  // Hidden: nothing is open (the cleanup of the last show released it).
  if (!screenActive) return;
  let cancelled = false;
  let task: ReturnType<PdfLib["getDocument"]> | null = null;
  renderGeneration.current += 1;
  renderedPages.current.clear();
  renderingPages.current.clear();
  paintedPages.current.clear();
  evicted.current.clear();
  pageProxies.current.clear();
  // Page geometry is per-document. Keeping the previous document's items
  // would let a selection on a not-yet-rendered page build an anchor from
  // the *old* paper's text. The route remounts on url change, so this is
  // belt-and-braces — but the component must honour its own url prop.
  pageGeometries.current.clear();
  // A pending "the observer moved the page, do not scroll" flag must not
  // survive into the next document and swallow its first deliberate jump.
  suppressPageScroll.current = false;
  cancelRenderTasks();
  setError(null);
  setPdf(null);
  setNumPages(0);
  setPageSize(null);
  setPageTexts([]);
  setPageItems(new Map());
  setPageLinks(new Map());
  setOutline([]);
  setJump({ status: pendingLocus.current ? "searching" : "idle" });

  if (!safeUrl) {
    setError("That PDF link is not allowed — only https URLs can be opened.");
    return;
  }

  void (async () => {
    try {
      const lib = await loadPdfLib();
      if (cancelled) return;
      const httpHeaders: Record<string, string> = {};
      if (relayPath(safeUrl).startsWith("/api/pdf-proxy?") && pdfProxyNeedsToken()) {
        const accessToken = await getContainer().auth.auth.getAccessToken();
        if (!accessToken) {
          if (!cancelled) setError("Sign in to open this PDF in the reader.");
          return;
        }
        httpHeaders.Authorization = `Bearer ${accessToken}`;
      }
      let source: { url: string } | { data: Uint8Array };
      if (readyCore().isCachePdfUrl(safeUrl)) {
        const stored = await readStoredPdfBytes(safeUrl);
        if (!stored) throw new Error("The stored copy of this PDF is missing.");
        source = { data: new Uint8Array(stored) };
      } else {
        // The desktop app cannot fetch a blob: URL; take the bytes behind it when this page made it.
        const objectBytes = await pdfObjectUrlBytes(safeUrl);
        source = objectBytes ? { data: objectBytes } : { url: safeUrl };
      }
      if (cancelled) return;
      task = openPdfDocument(lib, {
        ...source,
        isEvalSupported: false,
        ...(Object.keys(httpHeaders).length ? { httpHeaders, withCredentials: false } : {}),
      });
      if (cancelled) {
        try {
          task.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      const doc = await task.promise;
      if (cancelled) return;
      const first = await doc.getPage(1);
      if (cancelled) return;
      const base = first.getViewport({ scale: 1, rotation: 0 });
      setPageSize({ width: base.width, height: base.height });
      setPdf(doc);
      setNumPages(doc.numPages);

      let detected: ReaderOutlineItem[] = [];
      let bookmarks: ReaderOutlineItem[] | null = null;
      const publishOutline = () => {
        if (!cancelled && bookmarks !== null) setOutline(bookmarks.length ? bookmarks : detected);
      };
      // Extract text for search + outline (best-effort; never blocks rendering).
      void (async () => {
        try {
          const texts: DocumentPageText[] = [];
          const outlinePages: OutlineTextItem[][] = [];
          const itemsByPage = new Map<number, TextItemGeometry[]>();
          const unmeasuredLinks = new Map<number, PdfLink[]>();
          const linksToMeasure: {
            pageNumber: number;
            page: Awaited<ReturnType<PdfDocument["getPage"]>>;
            content: Awaited<ReturnType<Awaited<ReturnType<PdfDocument["getPage"]>>["getTextContent"]>>;
            items: TextItemGeometry[];
            found: PdfLink[];
          }[] = [];
          // Named destinations recur: every `[13]` in a paper points at the
          // same `cite.smith2013`, and each resolution is a round trip to the
          // pdf.js worker. Resolve each name once.
          const destinations = new Map<string, Promise<{ page: number; x?: number; y?: number } | null>>();
          const resolveNamed = (dest: unknown) => {
            if (typeof dest !== "string") return resolveDestination(doc, dest);
            let pending = destinations.get(dest);
            if (!pending) {
              pending = resolveDestination(doc, dest);
              destinations.set(dest, pending);
            }
            return pending;
          };
          const extractPage = async (n: number) => {
            const p = await doc.getPage(n);
            if (cancelled) return;
            const content = await p.getTextContent();
            if (cancelled) return;
            const items = textItemsFromContent(content);
            texts[n - 1] = { pageIndex: n - 1, text: buildPageText(items).text };
            itemsByPage.set(n, items);
            // The document's own links, two ways. A URL link is left to the
            // document (its rect defers ours). An internal `/Dest` link is
            // what hyperref writes over every `[13]` on an arXiv PDF, naming
            // the entry it cites, so its destination is resolved here to a
            // page and point and becomes the citation itself — exact where a
            // regex over the text layer guesses.
            try {
              const found: PdfLink[] = [];
              for (const a of await p.getAnnotations()) {
                if (a.subtype !== "Link" || !Array.isArray(a.rect) || a.rect.length < 4) continue;
                const rect = a.rect.slice(0, 4) as [number, number, number, number];
                if (typeof a.url === "string" && a.url) {
                  found.push({ rect, url: a.url });
                  continue;
                }
                const dest = await resolveNamed(a.dest);
                // The name too: `cite.kingma2014` says what the link is even
                // when the point it resolves to lands nowhere in the list.
                const destName = typeof a.dest === "string" ? a.dest : undefined;
                if (dest || destName) found.push({ rect, ...(dest ? { dest } : {}), ...(destName ? { destName } : {}) });
              }
              if (found.length && !cancelled) {
                unmeasuredLinks.set(n, found);
                linksToMeasure.push({
                  pageNumber: n,
                  page: p,
                  content,
                  items,
                  found,
                });
              }
            } catch {
              /* a page whose annotations will not load simply has none */
            }
            outlinePages[n - 1] = items.map((item) => ({
              str: item.str,
              fontSize: Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0),
              fontName: item.fontName ? content.styles[item.fontName]?.fontFamily ?? item.fontName : undefined,
              x: item.transform[4] ?? 0,
              y: item.transform[5] ?? 0,
              page: n,
              ...(readyCore().isRotatedText(item.transform) ? { rotated: true } : {}),
            }));
          };

          let nextPageIndex = 1;
          const cancelSignal = { get cancelled() { return cancelled; } };
          const worker = async () => {
            while (nextPageIndex <= doc.numPages && !cancelled) {
              const pageNum = nextPageIndex++;
              await extractPage(pageNum);
              if (cancelled) return;
              await idle(cancelSignal);
            }
          };
          await Promise.all([worker(), worker()]);
          for (let n = 1; n <= doc.numPages; n++) {
            texts[n - 1] ??= { pageIndex: n - 1, text: "" };
            outlinePages[n - 1] ??= [];
          }
          if (cancelled) return;

          setPageLinks(new Map(unmeasuredLinks));

          await idle(cancelSignal);
          if (cancelled) return;

          detected = readyCore().outlineFromText(outlinePages);
          publishOutline();
          setPageTexts(texts);
          setPageItems(itemsByPage);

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

          const measuredLinks = new Map<number, PdfLink[]>(unmeasuredLinks);
          try {
            while (linksToMeasure.length > 0) {
              if (cancelled) return;
              await idle(cancelSignal);
              if (cancelled) return;
              const entry = linksToMeasure.shift()!;
              try {
                const measureStart = perfStart();
                const measured = await measurePdfLinks(
                  lib,
                  entry.content,
                  entry.page.getViewport({ scale: 1, rotation: 0 }),
                  entry.items,
                  entry.found,
                );
                perfEnd("pdf:measure-links", measureStart, entry.pageNumber);
                measuredLinks.set(entry.pageNumber, measured);
              } catch {
                /* estimate instead */
              }
            }
            if (!cancelled) {
              setPageLinks(measuredLinks);
            }
          } finally {
            linksToMeasure.length = 0;
          }
        } catch {
          if (!cancelled) setPageTexts([]);
        }
      })();
      void (async () => {
        try {
          const raw = await doc.getOutline();
          if (cancelled) return;
          bookmarks = await mapOutline(doc, raw ?? []);
          publishOutline();
        } catch {
          bookmarks = [];
          publishOutline();
        }
      })();
    } catch (err) {
      if (cancelled) return;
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
  const proxies = pageProxies.current;
  const painted = paintedPages.current;
  return () => {
    cancelled = true;
    cancelRenderTasks();
    for (const page of proxies.values()) {
      try {
        page.cleanup();
      } catch {
        /* ignore */
      }
    }
    proxies.clear();
    try {
      task?.destroy();
    } catch {
      /* ignore */
    }
    // Leaving the reader (unmount or another screen on show) releases the
    // document and its bitmaps. Dropping `pdf` closes the PDFium copy too.
    setPdf(null);
    for (const page of [...painted]) evictPage(page);
    if (scratchCanvasRef.current) {
      scratchCanvasRef.current.width = 0;
      scratchCanvasRef.current.height = 0;
    }
  };
  // locus intentionally omitted — jump effect owns locus changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [safeUrl, cancelRenderTasks, screenActive]);

useEffect(() => {
  pendingLocus.current = locus;
}, [locus]);

// Track the reading place while on show. A hidden host has no boxes and reads
// as scrolled to the top, so its scroll events must not overwrite the anchor.
useEffect(() => {
  const host = containerRef.current;
  if (!host || !screenActive) return;
  const onScroll = () => {
    if (!host.getClientRects().length) return;
    const anchor = topPageAnchor(host);
    if (anchor) scrollAnchor.current = { url: safeUrl ?? "", ...anchor };
  };
  host.addEventListener("scroll", onScroll, { passive: true });
  return () => host.removeEventListener("scroll", onScroll);
}, [screenActive, safeUrl]);

// After the reopen lays the pages out, put the person back where they were.
// Skipped while a cited locus is pending: that jump owns the position.
useEffect(() => {
  const host = containerRef.current;
  const saved = scrollAnchor.current;
  if (!pdf || !host || !saved || saved.url !== (safeUrl ?? "") || pendingLocus.current) return;
  // The page boxes can land a few frames after the pdf, so look again each frame.
  let frame = 0;
  let tries = 0;
  const restore = () => {
    const page = host.querySelector<HTMLElement>(`[data-page="${saved.page}"]`);
    if (!page) {
      if (++tries < RESTORE_MAX_FRAMES) frame = requestAnimationFrame(restore);
      return;
    }
    const rel = page.getBoundingClientRect().top - host.getBoundingClientRect().top;
    host.scrollTop += scrollDeltaForAnchor(rel, saved.offset);
  };
  frame = requestAnimationFrame(restore);
  return () => cancelAnimationFrame(frame);
}, [pdf, safeUrl]);

const clearHighlights = useCallback(() => {
  containerRef.current?.querySelectorAll(".pdf-reader-hl").forEach((el) => el.remove());
}, []);

useEffect(() => {
  renderGeneration.current += 1;
  renderedPages.current.clear();
  renderingPages.current.clear();
  cancelRenderTasks();
  clearHighlights();
}, [scale, rotation, clearHighlights, cancelRenderTasks]);

useEffect(() => {
  if (!pdf || readPdfEngine() !== "pdfium") return;
  const ready = Promise.all([loadPdfium(), pdf.getData()])
    .then(([m, bytes]) => openPdfiumDocument(m, bytes))
    .catch((err: unknown) => {
      console.warn("[pdfium] falling back to pdf.js", err);
      return null;
    });
  pdfiumReady.current = ready;
  return () => {
    pdfiumReady.current = Promise.resolve(null);
    void ready.then((doc) => doc?.close());
  };
}, [pdf]);

  const evictPage = useCallback((pageNumber: number) => {
    const task = renderTasks.current.get(pageNumber);
    if (task) {
      try {
        task.cancel();
      } catch {
        /* ignore */
      }
      renderTasks.current.delete(pageNumber);
    }
    const layer = textLayers.current.get(pageNumber);
    if (layer) {
      try {
        layer.cancel();
      } catch {
        /* ignore */
      }
      textLayers.current.delete(pageNumber);
    }
    const pdfPage = pageProxies.current.get(pageNumber);
    if (pdfPage) {
      try {
        pdfPage.cleanup();
      } catch {
        /* ignore */
      }
      pageProxies.current.delete(pageNumber);
    }
    renderedPages.current.delete(pageNumber);
    renderingPages.current.delete(pageNumber);
    paintedPages.current.delete(pageNumber);
    evicted.current.set(pageNumber, (evicted.current.get(pageNumber) ?? 0) + 1);

    const host = containerRef.current?.querySelector<HTMLElement>(`[data-page="${pageNumber}"]`);
    if (host) {
      const canvas = host.querySelector("canvas");
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      const textLayer = host.querySelector<HTMLElement>(".pdf-reader-textlayer");
      if (textLayer) clearTextLayerBuilt(textLayer);
      textLayer?.replaceChildren();
    }
  }, []);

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
          const host = containerRef.current?.querySelector<HTMLDivElement>(
            `[data-page="${pageNumber}"]`,
          );
          if (!host) return;
          const pdfPage = await holdPageProxy(pageProxies.current, pageNumber, () => pdf.getPage(pageNumber), isStale);
          if (!pdfPage) return;
          const pdfium = await pdfiumReady.current;
          if (isStale()) return;
          // pdf.js `rotation` replaces the page's /Rotate; PDFium adds to it.
          const pdfiumDegrees = rotation - pdfPage.rotate;
          const viewport = pdfPage.getViewport({ scale, rotation });
          const canvas = host.querySelector("canvas");
          if (!(canvas instanceof HTMLCanvasElement)) return;
          const ctx = canvas.getContext("2d");
          if (!ctx) return;
          const size = canvasSize(viewport.width, viewport.height, window.devicePixelRatio || 1);
          const ratio = size.pixelWidth / size.cssWidth || 1;

          // Nothing on screen to keep yet, so paint straight in; the page box (not the row host) takes the size.
          const isFirstRender = canvas.width === 0 || !paintedPages.current.has(pageNumber);
          if (isFirstRender) {
            canvas.width = size.pixelWidth;
            canvas.height = size.pixelHeight;
            canvas.style.width = `${size.cssWidth}px`;
            canvas.style.height = `${size.cssHeight}px`;
            const pageBox = host.querySelector<HTMLElement>(".pdf-reader-page") ?? host;
            pageBox.style.width = `${size.cssWidth}px`;
            pageBox.style.height = `${size.cssHeight}px`;
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            const renderStart = perfStart();
            if (pdfium) {
              paintPdfiumPage(pdfium, ctx, pageNumber - 1, size.pixelWidth, size.pixelHeight, pdfiumDegrees);
            } else {
              const renderTask = pdfPage.render({ canvasContext: ctx, viewport });
              renderTasks.current.set(pageNumber, renderTask);
              try {
                await renderTask.promise;
              } finally {
                if (renderTasks.current.get(pageNumber) === renderTask) {
                  renderTasks.current.delete(pageNumber);
                }
              }
            }
            if (isStale()) return;
            paintedPages.current.add(pageNumber);
            perfEnd("pdf:page-render", renderStart, pageNumber);
          } else {
            // Paint offscreen and swap synchronously on zoom/rotate to prevent white flashing.
            const prevScratch = scratchQueue.current;
            let releaseScratch: () => void = () => {};
            scratchQueue.current = new Promise<void>((resolve) => {
              releaseScratch = resolve;
            });
            await prevScratch;
            try {
              if (isStale()) return;
              if (!scratchCanvasRef.current) {
                scratchCanvasRef.current = document.createElement("canvas");
              }
              const scratch = scratchCanvasRef.current;
              scratch.width = size.pixelWidth;
              scratch.height = size.pixelHeight;
              const scratchCtx = scratch.getContext("2d");
              if (!scratchCtx) return;
              scratchCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
              const renderStart = perfStart();
              if (pdfium) {
                paintPdfiumPage(pdfium, scratchCtx, pageNumber - 1, size.pixelWidth, size.pixelHeight, pdfiumDegrees);
              } else {
                const renderTask = pdfPage.render({ canvasContext: scratchCtx, viewport });
                renderTasks.current.set(pageNumber, renderTask);
                try {
                  await renderTask.promise;
                } finally {
                  if (renderTasks.current.get(pageNumber) === renderTask) {
                    renderTasks.current.delete(pageNumber);
                  }
                }
              }
              if (isStale()) return;
              canvas.width = scratch.width;
              canvas.height = scratch.height;
              canvas.style.width = `${size.cssWidth}px`;
              canvas.style.height = `${size.cssHeight}px`;
              const pageBox = host.querySelector<HTMLElement>(".pdf-reader-page") ?? host;
              pageBox.style.width = `${size.cssWidth}px`;
              pageBox.style.height = `${size.cssHeight}px`;
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.drawImage(scratch, 0, 0);
              scratch.width = 0;
              scratch.height = 0;
              paintedPages.current.add(pageNumber);
              perfEnd("pdf:page-render", renderStart, pageNumber);
            } finally {
              if (scratchCanvasRef.current) {
                scratchCanvasRef.current.width = 0;
                scratchCanvasRef.current.height = 0;
              }
              releaseScratch();
            }
          }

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
            geometry?.contentHash === (contentHash || undefined) &&
            rescaleTextLayer(textLayer, rotation, viewport.scale)
          ) {
            renderedPages.current.add(pageNumber);
            return;
          }
          clearTextLayerBuilt(textLayer);
          textLayers.current.get(pageNumber)?.cancel();
          textLayers.current.delete(pageNumber);
          textLayer.replaceChildren();
          const content = await pdfPage.getTextContent();
          if (isStale()) return;
          const lib = await loadPdfLib();
          if (isStale()) return;
          const geometryItems: PageTextItem[] = [];
          for (const raw of content.items) {
            const it = raw as {
              str?: string;
              transform?: number[];
              width?: number;
              height?: number;
              hasEOL?: boolean;
            };
            if (typeof it.str !== "string" || !Array.isArray(it.transform)) continue;
            geometryItems.push({
              str: it.str,
              transform: it.transform,
              width: typeof it.width === "number" ? it.width : 0,
              height: typeof it.height === "number" ? it.height : 0,
              hasEOL: Boolean(it.hasEOL),
            });
          }
          // Another render of this page may have filled the layer while this one
          // waited; without this both sets of words stack in it and a selection
          // jumps between the copies.
          textLayers.current.get(pageNumber)?.cancel();
          textLayer.replaceChildren();
          const layer = createPdfTextLayer(lib, textLayer, content, viewport);
          textLayers.current.set(pageNumber, layer);
          await layer.render();
          if (isStale() || textLayers.current.get(pageNumber) !== layer) return;
          if (
            layer.textDivs.length !== geometryItems.length ||
            layer.textContentItemsStr.some((str, i) => str !== geometryItems[i]?.str)
          ) {
            throw new Error("PDF text item mapping changed.");
          }
          // Selection and citation decoration key on the item index.
          layer.textDivs.forEach((div, index) => div.setAttribute("data-item-index", String(index)));
          markTextLayerBuilt(textLayer, rotation);
          perfEnd("pdf:text-layer", textStart, pageNumber);
          const base = pdfPage.getViewport({ scale: 1, rotation: 0 });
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
    pageLinks,
    outline,
    error,
    safeUrl,
    openUrl,
    pageGeometries,
    suppressPageScroll,
    renderPage,
    evictPage,
    clearHighlights,
    pendingLocus,
  };
}
