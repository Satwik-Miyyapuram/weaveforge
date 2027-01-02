"use client";

/**
 * InkReader: dedicated Read mode viewer for ink notes.
 *
 * Renders all note pages continuously in a crisp, non-interactive reading
 * surface: vector SVG strokes, paper background, text underlay, and placed
 * figures. Mounts no WebGL canvas or web worker, giving maximum sharpness,
 * zero drawing latency, and text selection capability.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ToolbarSlot } from "@/components/toolbar-slot";
import { INK_A4_HEIGHT, INK_A4_WIDTH, INK_COLOURS, INK_PEN_WIDTHS } from "@weaveforge/core";
import { loadInkPages, type InkStoredPage } from "../application/parts-1";
import { awaitInkWrites } from "../application/parts";
import { INK_RENDER_COLOURS, readThemePalette, type InkPalette } from "../render/parts-1";
import type { InkHostDeps } from "./ink-host-types";
import { InkPageStatic } from "./ink-page-static";
import { pureInkPageText } from "./ink-sheet-underlay";
import { inkFlowingPages } from "../application/ink-flowing-flag";
import { loadFlowingNote, readOnlyInkChunks } from "./ink-flowing-note";
import { sheetRowsOfLine, useFlowedTextPages } from "./ink-text-flow";
import { useDecodedStrokes } from "./use-decoded-strokes";
import { useGhostImages } from "./use-ghost-images";
import { useInkFigureUrls } from "./use-ink-figure-urls";
import {
  inkSheetImageFetchBlob,
  useInkSheetImageUrls,
  useStableResolver,
} from "./use-ink-sheet-images";
import { OverlayScrollbar } from "@/components/overlay-scrollbar";
import { logToApp } from "@/lib/error-report/app-log";
import { readyCore, typedCore } from "@/lib/rust-core";
import { InkBar } from "./ink-bar";
import { useWikilinkNavigation } from "@/lib/hooks/use-cite-links";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useInkScrollNav } from "./use-ink-scroll-nav";
import { seamOverflowInto, withSeamOverflow } from "./ink-seam-overflow";

export interface InkReaderProps {
  noteId: string;
  body: string;
  deps: InkHostDeps;
  /**
   * The paper this note belongs to, when the sheet is a paper's Notes tab.
   * Its figures are `paperimg:` blobs behind the papers facade, and without
   * the id there is nothing those paths could resolve to.
   */
  paperId?: string | null;
}

const noop = () => {};

export function InkReader({ noteId, body, deps, paperId = null }: InkReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(800);
  const [zoom, setZoom] = useState(1);
  // The page at the top third of the view, for the bar's page field.
  const [page, setPage] = useState(1);
  const [palette, setPalette] = useState<InkPalette>(INK_RENDER_COLOURS);
  const [pages, setPages] = useState<readonly InkStoredPage[] | null>(null);

  const parsed = useMemo(() => readyCore().readInkNoteBody(body), [body]);
  const meta = parsed.meta;
  const textPages = useMemo(
    () => typedCore().splitInkTextLayer(parsed.text),
    [parsed.text],
  );

  const pageSize = useMemo(
    () => typedCore().clampInkPageSize(INK_A4_WIDTH, INK_A4_HEIGHT),
    [],
  );

  const scale = useMemo(
    () => readyCore().fitScale(containerWidth, pageSize.width) * zoom,
    [containerWidth, pageSize.width, zoom],
  );

  // Load stored chunk pages for the note — after the host that may have just
  // unmounted has finished writing its last save. A flowing note loads as the
  // host lays it out; the reader never writes, so moved ink is not stored again.
  const [flowingSheets, setFlowingSheets] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    const rowsOfLine = sheetRowsOfLine(pageSize);
    void awaitInkWrites(noteId)
      .then(async () => {
        const flowing = inkFlowingPages()
          ? await loadFlowingNote(readOnlyInkChunks(deps.chunks), noteId, meta, textPages, rowsOfLine)
          : null;
        return flowing ?? { pages: await loadInkPages(deps.chunks, noteId, meta), layout: null };
      })
      .then(({ pages: loaded, layout }) => {
        if (!live) return;
        setPages(loaded);
        setFlowingSheets(layout?.sheets ?? null);
      })
      // The reader only shows; a failed load leaves the pages it has (21-17).
      .catch((err: unknown) => {
        logToApp({ level: "error", source: "ink", message: `Could not load the ink of ${noteId}`, detail: String(err) });
      });
    return () => {
      live = false;
    };
  }, [deps.chunks, noteId, meta, textPages, pageSize]);

  // Decode strokes for all pages.
  const strokesMap = useDecodedStrokes({ pages });

  // Track text layers and background images for each page.
  const textPagesRef = useRef(textPages);
  textPagesRef.current = textPages;
  // Shown flowed, as the ink editor shows it (§ink-text-flow): what runs
  // past a page's foot continues on the next, and past the last, on new ones.
  const pureTextPages = useMemo(
    () => (flowingSheets ?? textPages).map((text) => pureInkPageText(text)),
    [flowingSheets, textPages],
  );
  const flowedText = useFlowedTextPages(pureTextPages, pageSize, scale);
  const pageCount = Math.max(pages?.length ?? 1, textPages.length, flowedText.length);

  const ghosts = useGhostImages({
    fetchBlob: deps.assets.fetchBlob,
    textPagesRef,
    pageCount,
    pageIndex: -1,
  });

  // Collect and load figures across all pages.
  const pageFiguresList = useMemo(
    () => textPages.map((pageText) => typedCore().inkPageFigures(pageText)),
    [textPages],
  );
  const allFigures = useMemo(() => pageFiguresList.flat(), [pageFiguresList]);

  const figureUrls = useInkFigureUrls({
    fetchBlob: (path) => inkSheetImageFetchBlob(path, deps, paperId),
    figures: allFigures,
  });

  // Inline images in the underlay text: `vault:` and, on a paper's Notes tab,
  // `paperimg:`. The identity is stable so a landing fetch does not re-run the
  // underlay's markdown pass and throw its mermaid diagrams away.
  const sheetImages = useInkSheetImageUrls(parsed.text, paperId);
  const resolveImageSrc = useStableResolver(sheetImages.resolveImageSrc);
  // `[[links]]` read as links, as in a typed note's Read view (DA-101).
  const { resolveWikilink, onWikilinkClick } = useWikilinkNavigation();

  // Measure container width before the first paint, so the page opens fitted.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Sync theme palette.
  useEffect(() => {
    const refresh = () => setPalette(readThemePalette(document));
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-mode", "data-custom-theme", "style", "class"],
    });
    return () => observer.disconnect();
  }, []);

  // Follow the page in view as the reader scrolls.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let rafId = 0;
    const updatePage = () => {
      rafId = 0;
      const line = scroller.scrollTop + scroller.clientHeight / 3;
      let current = 1;
      const children = scroller.children;
      for (let i = 0; i < children.length; i++) {
        if ((children[i] as HTMLElement).offsetTop <= line) current = i + 1;
      }
      setPage(current);
    };
    const onScroll = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(updatePage);
    };
    updatePage();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    };
  }, [pageCount]);

  // Stable so the memoised page field skips pen-move renders (input budget).
  const goToPage = useCallback(
    (target: number) => {
      const child = scrollRef.current?.children[Math.max(0, Math.min(pageCount, target) - 1)];
      child?.scrollIntoView({ block: "start" });
    },
    [pageCount],
  );

  // Wheel zoom about the pointer, page keys and the mouse pan, as in the editor.
  useInkScrollNav(scrollRef, setZoom);

  // Keyboard zoom shortcuts (Ctrl++, Ctrl+-, Ctrl+0), while this screen is on show.
  const active = useScreenActive();
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (typedCore().isEditableReaderTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "+" || key === "=" || e.code === "Equal" || e.code === "NumpadAdd" || e.key === "Add") {
          e.preventDefault();
          setZoom((z) => readyCore().inkZoomIn(z));
        } else if (key === "-" || key === "_" || e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "Subtract") {
          e.preventDefault();
          setZoom((z) => readyCore().inkZoomOut(z));
        } else if (key === "0" || e.code === "Digit0" || e.code === "Numpad0") {
          e.preventDefault();
          setZoom(1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  return (
    <div
      className="ink-reader"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        minHeight: 0,
        background: "var(--bg)",
      }}
    >
      {/* The one bar, read-only: pages and zoom work, the pen is greyed. In the
          Editor it goes up to the one toolbar, shown while focused. */}
      <ToolbarSlot>
        <InkBar
          readOnly
          tool="pen"
          colour={INK_COLOURS[0]}
          width={INK_PEN_WIDTHS[1]}
          onTool={noop}
          onColour={noop}
          onWidth={noop}
          onUndo={noop}
          onRedo={noop}
          onSelect={noop}
          selectPointer
          page={page}
          pages={pageCount}
          onPrevPage={() => goToPage(page - 1)}
          onNextPage={() => goToPage(page + 1)}
          onGoToPage={goToPage}
          zoom={zoom}
          onZoom={setZoom}
        />
      </ToolbarSlot>
      <div style={{ position: "relative", flex: 1, minHeight: 0, width: "100%", overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <div
          className="ink-page-scroll"
          ref={scrollRef}
          // A flowing note's sheets are one surface: they meet, and ink runs over the seams.
          style={{ flex: 1, minHeight: 0, ...(flowingSheets ? { ["--ink-page-gap" as string]: "0px" } : {}) }}
        >
          {Array.from({ length: pageCount }, (_, index) => {
            const pageFigures = pageFiguresList[index];
            return (
              <InkPageStatic
                key={`read-page-${index}`}
                index={index}
                pageSize={pageSize}
                scale={scale}
                paper={pages?.[index]?.paper ?? meta.paper ?? "blank"}
                backgroundUrl={ghosts.get(index) ?? null}
                figures={pageFigures}
                figureUrls={figureUrls}
                pureText={flowedText[index] ?? ""}
                resolveImageSrc={resolveImageSrc}
                resolveWikilink={resolveWikilink}
                onWikilinkClick={onWikilinkClick}
                strokes={
                  flowingSheets
                    ? withSeamOverflow(strokesMap.get(index), seamOverflowInto(strokesMap, index, pageSize.height))
                    : strokesMap.get(index)
                }
                palette={palette}
              />
            );
          })}
        </div>
        <OverlayScrollbar scrollRef={scrollRef} />
      </div>
    </div>
  );
}
