"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { readyCore } from "@/lib/rust-core";
import { nearestFirst, type PageExtent } from "./render-order";
import type { PdfDocument } from "./types";

/** Pages farther than this from the window lose their bitmap; text layers keep the core's wider radius. */
const CANVAS_KEEP_RADIUS = 1;

export interface UsePdfPageWindowOpts {
  rootRef: RefObject<HTMLElement | null>;
  pdf: PdfDocument | null;
  numPages: number;
  /** The screen is hidden: hold no painted pages. */
  released: boolean;
  renderPage: (n: number) => Promise<void>;
  evictPage: (n: number) => void;
  /** Frees a page's bitmap and keeps its text layer. */
  evictCanvas: (n: number) => void;
  onVisibleChange: (ratios: ReadonlyMap<number, number>) => void;
}

/** Renders pages one viewport ahead, frees pages beyond the keep radius, reports on-screen ratios. */
export function usePdfPageWindow(opts: UsePdfPageWindowOpts): void {
  const { rootRef, pdf, numPages, released, renderPage, evictPage, evictCanvas, onVisibleChange } = opts;
  const onVisibleChangeRef = useRef(onVisibleChange);
  useEffect(() => {
    onVisibleChangeRef.current = onVisibleChange;
  });
  // A zoom brings a new renderPage; the observers stay and only the pages
  // already near the view paint again (the effect at the bottom).
  const renderPageRef = useRef(renderPage);
  useEffect(() => {
    renderPageRef.current = renderPage;
  });
  // PDF.js rejects getPage/render while its worker-side cleanup is still running.
  const cleanupRef = useRef<Promise<void> | null>(null);
  const renderAfterCleanup = useCallback(async (n: number) => {
    if (cleanupRef.current) await cleanupRef.current;
    return renderPageRef.current(n);
  }, []);
  const nearRef = useRef<ReadonlySet<number>>(new Set());

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !pdf || numPages === 0) return;
    if (released) {
      // Free every painted page and PDF.js's font and page caches; the pages in view
      // paint again when the observers below start over on return.
      for (let n = 1; n <= numPages; n++) evictPage(n);
      const done: Promise<void> = pdf
        .cleanup()
        .catch(() => {
          /* a render still winding down; its page is freed on the next release */
        })
        .then(() => {
          if (cleanupRef.current === done) cleanupRef.current = null;
        });
      cleanupRef.current = done;
      return;
    }

    const near = new Set<number>();
    nearRef.current = near;
    // Every page counts as held, so one painted under an earlier observer is freed too.
    const held = new Set<number>(Array.from({ length: numPages }, (_, i) => i + 1));
    const painted = new Set<number>(held);
    const pageOf = (el: Element) => Number((el as HTMLElement).dataset.page);

    const windowObserver = new IntersectionObserver(
      (entries) => {
        const entering: PageExtent[] = [];
        for (const entry of entries) {
          const n = pageOf(entry.target);
          if (!n) continue;
          if (entry.isIntersecting) {
            near.add(n);
            held.add(n);
            painted.add(n);
            entering.push({ page: n, top: entry.boundingClientRect.top, bottom: entry.boundingClientRect.bottom });
          } else {
            near.delete(n);
          }
        }
        paintNearestFirst(root, entering, renderAfterCleanup);
        for (const p of readyCore().pagesToEvict([...held], [...near])) {
          evictPage(p);
          held.delete(p);
          painted.delete(p);
        }
        for (const p of readyCore().pagesToEvict([...painted], [...near], CANVAS_KEEP_RADIUS)) {
          evictCanvas(p);
          painted.delete(p);
        }
      },
      { root, rootMargin: "100% 0px", threshold: 0 },
    );

    // Unmargined, so the current page is the one actually on screen.
    const ratios = new Map<number, number>();
    const visibleObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = pageOf(entry.target);
          if (n) ratios.set(n, entry.intersectionRatio);
        }
        onVisibleChangeRef.current(ratios);
      },
      { root, threshold: [0, 0.25, 0.35, 0.5, 0.75, 1] },
    );

    root.querySelectorAll("[data-page]").forEach((el) => {
      windowObserver.observe(el);
      visibleObserver.observe(el);
    });
    return () => {
      nearRef.current = new Set();
      windowObserver.disconnect();
      visibleObserver.disconnect();
    };
  }, [rootRef, pdf, numPages, released, renderAfterCleanup, evictPage, evictCanvas]);

  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const root = rootRef.current;
    if (!root || released) return;
    const entering: PageExtent[] = [];
    for (const n of nearRef.current) {
      const el = root.querySelector(`[data-page="${n}"]`);
      if (!el) continue;
      const box = el.getBoundingClientRect();
      entering.push({ page: n, top: box.top, bottom: box.bottom });
    }
    paintNearestFirst(root, entering, renderAfterCleanup);
  }, [renderPage, rootRef, released, renderAfterCleanup]);
}

/** Repaints after a zoom run one at a time, so the page in view goes first. */
function paintNearestFirst(root: HTMLElement, pages: PageExtent[], paint: (n: number) => Promise<void>): void {
  const box = root.getBoundingClientRect();
  for (const n of nearestFirst(pages, (box.top + box.bottom) / 2)) void paint(n);
}
