"use client";

/**
 * The ink host: what `document-host.tsx` mounts for `kind === "ink_page"`.
 *
 * Everything the ink view is, in one component that the kind table can point
 * at (§6.1). It owns the tool state, the canvas, the pen hook and the
 * worker's non-pen traffic; {@link InkBar}, {@link InkPage} and
 * {@link InkTextLayer} are the presentational parts, and the wiring it used
 * to hold inline is now the hooks it names: the saves and the sidecar
 * (§use-ink-note-store), the pen (§use-ink-pen), the worker's answers
 * (§use-ink-worker-rpc), the layout (§use-ink-layout), page media
 * (§use-ink-page-media), what a page change does (§use-ink-page-lifecycle),
 * recognition (§use-ink-recognition), the ghosts (§use-ghost-images), the
 * keyboard (§use-ink-shortcuts) and the rail (§ink-rail).
 *
 * Three things about *this* layer are load-bearing:
 *
 * - **Stacking.** The canvas is the topmost element of the page area and the
 *   bar and the text column are siblings *outside* the page container. A
 *   translucent `desynchronized` canvas with DOM above it silently loses the
 *   low-latency path (§6.1, §6.2.8); the CSS and this markup are the two
 *   halves of that rule.
 * - **The live stroke is not in React.** The hook hands samples straight to
 *   the worker; the only state that changes during a stroke is the committed
 *   count, which the worker reports once per stroke.
 * - **One worker, one door.** Loading a page, resizing, the viewport
 *   transform, erase, undo, lasso, save and export all go through `pen.send`,
 *   because the pen path owns the worker and a second one would double the
 *   geometry.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PromptDialog } from "@/components/prompt-dialog";
import { ToolbarSlot } from "@/components/toolbar-slot";
import { INK_A4_HEIGHT, INK_A4_WIDTH, type InkHand, type InkPaper, type InkNoteMeta, type RecognisedLine } from "@weaveforge/core";
import { readyCore, typedCore } from "@/lib/rust-core";
import { useWikilinkNavigation } from "@/lib/hooks/use-cite-links";

import { INK_RENDER_COLOURS, type InkPalette } from "../render/parts-1";
import type { InkWorkerMessage } from "../application/capture-protocol";
import type { InkStoredPage } from "../application/parts-1";
import { InkBar } from "./ink-bar";
import { InkFileInputs, type InkFileHandlers } from "./ink-file-inputs";
import { InkTuningPanel } from "./ink-tuning-panel";
import { InkSelectionChip } from "./ink-selection-chip";
import { InkFigures } from "./ink-figures";
import { InkSheetTextUnderlay } from "./ink-sheet-underlay";
import { useInkSelection } from "./use-ink-selection";
import { InkPage } from "./ink-page";
import { useSheetProjection } from "./use-sheet-projection";
import { useUnmountEndsStroke } from "./use-unmount-ends-stroke";
import { useLatestRef } from "./use-latest-ref";
import { InkRail } from "./ink-rail";
import { InkStoreAlert } from "./ink-store-alert";
import { InkTextLayer } from "./ink-text-layer";
import { sheetRowsOfLine, useSheetTextPages } from "./ink-text-flow";
import { useDecodedStrokes } from "./use-decoded-strokes";
import { InkPageInk } from "./ink-page-ink";
import { useLiveSheetInk } from "./use-live-sheet-ink";
import { useFlowingSheetInk } from "./use-flowing-sheet-ink";
import { useInkEditActions } from "./use-ink-edit-actions";
import { useGhostImages } from "./use-ghost-images";
import { useInkSheetImages } from "./use-ink-sheet-images";
import { InkActiveFigureEditor, useFigureDrop, useInkFigures } from "./use-ink-figures";
import { useInkLayout } from "./use-ink-layout";
import { useInkNativeOverlay } from "./use-ink-native-overlay";
import { useInkNoteStore } from "./use-ink-note-store";
import { useInkPageLifecycle } from "./use-ink-page-lifecycle";
import { useInkPageMedia } from "./use-ink-page-media";
import { useInkPen } from "./use-ink-pen";
import { useInkMetaSetters } from "./use-ink-meta-setters";
import { useInkPrefs } from "./use-ink-prefs";
import { InkBoardLayer, boardCentre, type InkBoardView } from "./ink-board-layer";
import { useInkPageHistory } from "./use-ink-page-history";
import { useInkShortcuts } from "./use-ink-shortcuts";
import { useCentredZoom } from "./use-ink-scroll-nav";
import { useInkWorkerRpc } from "./use-ink-worker-rpc";
import { useInkRecognition } from "./use-ink-recognition";
import { InkPrintPreview } from "./ink-print-preview";
import { usePageExport } from "./use-page-export";
import { pageGapPx } from "./ink-bar-more";
import { seamOverflowInto, wantsSheetAfter } from "./ink-seam-overflow";
import { usePageGap } from "./use-page-gap";
import type { InkHostProps } from "./ink-host-types";

export type { InkHostDeps, InkHostPage, InkHostProps } from "./ink-host-types";

export function InkHost({
  noteId,
  title,
  body,
  deps,
  initialPage = 0,
  onSave,
  paperId = null,
  board,
}: InkHostProps) {
  const [pageIndex, setPageIndex] = useState(initialPage);
  /**
   * The page on screen, for a flow that takes several awaits to finish.
   *
   * Putting an image on a page means uploading it first, and by the time the
   * upload resolves the reader may be looking at the page the flow just made —
   * so a callback that finished later cannot ask the `pageIndex` it closed over.
   * This is that question with a live answer: it decides whether the page the
   * work was for is still the one in front of the user.
   */
  const pageIndexRef = useLatestRef(pageIndex);
  const [showTextLayer, setShowTextLayer] = useState<boolean>(false);
  /** On a board, the Text tool is in hand: a drag makes a box, the pen does not ink. */
  const [boxTool, setBoxTool] = useState(false);
  const { tool, setTool, cursorMode, enterCursor, colour, onColourChange, onPenApproach, ...widths } =
    useInkPrefs();
  const { width, highlighterWidth } = widths;
  const [zoom, setZoom] = useState(1);
  // The zoom as of this render, for the pen's filter mid-stroke.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [pageGap, setPageGap] = usePageGap();
  const [containerWidth, setContainerWidth] = useState(0);
  /** The scroller's visible box: the canvas is never larger than this. */
  const [view, setView] = useState({ width: 0, height: 0 });
  const sheetRef = useRef<HTMLDivElement>(null);
  /** The pages, once the sidecar has answered; `pageCount` is what React renders from. */
  const pagesRef = useRef<InkStoredPage[] | null>(null);
  const [pageCount, setPageCount] = useState(0);
  /** What the file input is for: a PDF whose page becomes a new page here. */
  const pdfInputRef = useRef<HTMLInputElement>(null);
  /** What the second file input is for: an image for this page, as a figure. */
  const imageInputRef = useRef<HTMLInputElement>(null);
  /**
   * The pane, focused on a pointer-down. A `paste` goes to the focused element
   * and a canvas is not one, so the wrap takes focus itself — which is also
   * what keeps a screenshot pasted into the note editor out of here.
   */
  const wrapRef = useRef<HTMLDivElement>(null);
  /** The header, as it will be written back. */
  const metaRef = useRef<InkNoteMeta>(readyCore().readInkNoteBody(body).meta);
  /** The writing hand, mirrored into state so the bar and the gate follow it. */
  const [hand, setHandState] = useState<InkHand>(metaRef.current.hand);
  const [paper, setPaperState] = useState<InkPaper>(metaRef.current.paper);
  /** The text layer's pages, for the body (§4.2). */
  const textPagesRef = useRef<string[]>(
    typedCore().splitInkTextLayer(readyCore().readInkNoteBody(body).text),
  );
  /** Every page's flowed text, for the print (assigned in render below). */
  const flowedTextRef = useRef<readonly string[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** The bar zooms about the middle of the view, so a board keeps what is on show. */
  const centredZoom = useCentredZoom(scrollRef, setZoom);
  /**
   * The theme's ink colours, read off the document. State rather than a ref
   * because the trail's style and the native overlay's tool depend on it.
   */
  const [palette, setPalette] = useState<InkPalette>(INK_RENDER_COLOURS);

  /**
   * The worker's answers, by request id (§use-ink-worker-rpc): history counts,
   * the page's size, the lasso's selection, and the three asks. The door is a
   * ref because the pen hook — which owns it — takes this hook's answer
   * handler as one of its own inputs.
   */
  const sendRef = useRef<((message: InkWorkerMessage, transfer?: Transferable[]) => void) | null>(null);
  const rpc = useInkWorkerRpc({
    sendRef,
    initialPageSize: board
      ? { width: board.size, height: board.size }
      : {
          width: INK_A4_WIDTH,
          height: INK_A4_HEIGHT,
        },
  });
  const {
    history,
    setStrokes,
    selection,
    setSelection,
    selectionBounds,
    setSelectionBounds,
    pageSize,
    sheetInk,
    onEvent,
    requestModel,
    requestSave,
    requestExport,
  } = rpc;

  const scale = useMemo(
    () => readyCore().fitScale(containerWidth, INK_A4_WIDTH) * zoom,
    [containerWidth, zoom],
  );
  const page: InkStoredPage = pagesRef.current?.[pageIndex] ?? {
    chunkId: "",
    chunk: null,
    paper: metaRef.current.paper,
  };

  /** Every page's image, the live one's too (§use-ghost-images). */
  const ghostImages = useGhostImages({
    fetchBlob: deps.assets.fetchBlob,
    textPagesRef,
    pageCount,
    pageIndex,
  });
  /** Client coordinates to page units (§use-sheet-projection). */
  const project = useSheetProjection(sheetRef, pageSize);
  /** The rows a source line wraps to on the sheet, which lays a flowing note out. */
  const rowsOfLine = useMemo(() => sheetRowsOfLine(pageSize), [pageSize]);

  /** Declared before the store and the pen: see §use-unmount-ends-stroke. */
  const { endStrokeRef, unmountedRef } = useUnmountEndsStroke();

  /**
   * The note's own saves (§use-ink-note-store): the header and body written
   * late, the sidecar loaded once, a blank page appended on ask. Placed here
   * because the pen below needs `scheduleSave` and the store needs the RPC's
   * `requestSave` above.
   */
  const {
    noteBody,
    saveBody,
    scheduleSave,
    flushSave,
    chunkVersion,
    ensurePageCount,
    onAddPage,
    goToPage,
    loadError,
    canInk,
    flowingSheets,
    reload,
  } = useInkNoteStore({
      noteId,
      onSave,
      body,
      chunks: deps.chunks,
      metaRef,
      pagesRef,
      textPagesRef,
      requestSave,
      pageIndex,
      pageCount,
      setPageCount,
      setPageIndex,
      // A board is one square page, never flowed into A4 sheets.
      rowsOfLine: board ? undefined : rowsOfLine,
      backup: deps.backup,
    });

  // A flowing note is one surface: a stroke crosses a seam whole (ink-seam-overflow.ts).
  const seamless = flowingSheets !== null;
  /**
   * A flowing note's sheets are one page in the worker (ink-flowing-surface.ts),
   * sheet i starting `i * height` down it: what goes to the worker is moved
   * by the live sheet's top, so the page shown never changes what is drawn on.
   */
  const workerPage = seamless ? 0 : pageIndex;
  const sheetOriginY = seamless ? pageIndex * pageSize.height : 0;
  const sheetOriginRef = useRef(sheetOriginY);
  sheetOriginRef.current = sheetOriginY;
  const workerProject = useCallback<typeof project>(
    (x, y) => {
      const at = project(x, y);
      return at && { x: at.x, y: at.y + sheetOriginRef.current };
    },
    [project],
  );
  /**
   * The rail's static slots draw from the chunks; `chunkVersion` is what
   * tells them a page just written has new ink, since the list is a ref.
   */
  const savedStrokes = useDecodedStrokes({
    pages: pagesRef.current,
    version: chunkVersion,
    live: seamless ? null : sheetInk,
  });
  /** A flowing note's sheets cut from the worker's one page (§use-flowing-sheet-ink). */
  const strokesMap = useFlowingSheetInk({
    sheetInk: seamless ? sheetInk : null,
    saved: savedStrokes,
    count: pageCount,
    height: pageSize.height,
    selection,
    sendRef,
  });

  /** The live sheet's ink (§use-live-sheet-ink). */
  const liveSheet = useLiveSheetInk({
    sheetInk: seamless ? null : sheetInk,
    pageIndex,
    saved: strokesMap.get(pageIndex),
    selection,
    sendRef,
  });
  const sheetStrokes = liveSheet.strokes;
  const hiddenInk = liveSheet.hidden;

  /**
   * The pen (§use-ink-pen): capture, haptics, and the one worker door it
   * owns. The RPC's asks ride on the ref because the answer handler is one
   * of the pen's own inputs.
   */
  const { pen, penHandlers, nib } = useInkPen({
    canvasRef,
    sheetRef,
    project: workerProject,
    filterScale: () => zoomRef.current,
    pageIndex: workerPage,
    tool,
    width,
    highlighterWidth,
    colour,
    hand,
    palette,
    onEvent,
    onPenApproach,
    onStrokeEnd: () => {
      // A stroke acknowledged after unmount was already saved at teardown; a
      // timer started now would post into a pen that has gone.
      if (unmountedRef.current) return;
      // One state change per stroke, as the hook's doc comment promises.
      setStrokes((count) => count + 1);
      scheduleSave();
    },
    haptics: deps.haptics?.bind(deps),
  });

  const { send } = pen;
  // The worker's door, handed to the RPC hook's asks: the pen exists now, and
  // every ask runs after this render.
  sendRef.current = (message, transfer) => send(message, transfer);
  // The store's timer is what its unmount flush writes; a stroke ended here
  // must start it, since the stroke's own ack comes after the flush.
  endStrokeRef.current = () => {
    if (pen.session.endStroke()) scheduleSave();
  };

  /**
   * Whether a stroke is in flight, by ref: the scroll watcher asks this
   * rather than closing over the session, so a stable answer can be one of
   * its dependencies.
   */
  const penSessionRef = useRef(pen.session);
  penSessionRef.current = pen.session;
  const penSessionActive = useCallback(
    () => penSessionRef.current.active,
    [],
  );

  /** The paper and the hand are the note's: each change is a save (§use-ink-meta-setters). */
  const { setPaper, setHand } = useInkMetaSetters({ metaRef, pagesRef, setHandState, setPaperState, scheduleSave });

  /**
   * The current page's recognition, for the column and for corrections
   * (§use-ink-recognition). Asked for here rather than at the top of the
   * component because the flow needs `requestModel`, which needs the worker
   * the pen hook owns.
   */
  const recognition = useInkRecognition({
    recogniser: deps.recogniser.bind(deps),
    hints: deps.hints.bind(deps),
    requestModel,
    sendReplace: (page, pageIndex) =>
      send({ type: "replace-page", pageIndex, page }),
    metaRef,
    textPagesRef,
    pageIndex: workerPage,
    scheduleSave,
  });
  const { recognised, recognising, progress, unavailable, setUnavailable } =
    recognition;

  /** The page's figures (§use-ink-figures): the text layer's block, mirrored. */
  /** One undo order for strokes and figure edits (§use-ink-page-history). */
  const pageHistory = useInkPageHistory({ depth: history.undo, pageIndex: workerPage, figurePage: pageIndex });
  const inkSteps = board?.history?.inkSteps;
  useEffect(() => {
    inkSteps?.(pageHistory.undoSteps, pageHistory.redoSteps);
  }, [inkSteps, pageHistory.undoSteps, pageHistory.redoSteps]);
  const figureState = useInkFigures({
    textPagesRef,
    pageIndexRef,
    scheduleSave,
    onStep: pageHistory.record,
  });
  const { figures, figuresRef, setFigures, figureControls, setFigureControls } = figureState;
  const { onFiguresChange, onFigureChange } = figureState;

  /**
   * Page media (§use-ink-page-media): a page's background and its figures,
   * by the three doors they arrive through — the bar's buttons, a drop, a
   * paste. The flows own their uploads and their dialogs; the host owns the
   * worker they tell and the page count they grow.
   */
  const media = useInkPageMedia({
    noteId,
    chunks: deps.chunks,
    assets: deps.assets,
    pagesRef,
    metaRef,
    textPagesRef,
    pageIndexRef,
    pageSize,
    noteBody: () => noteBody().body,
    saveBody,
    flushSave,
    scheduleSave,
    onFiguresChange,
    figuresRef,
    selectFigure: figureState.setFigureControls,
    setUnavailable,
    onBackgroundReady: (image, index) =>
      send({ type: "set-background", image, index }, [image]),
    onBackgroundCleared: () => send({ type: "set-background", image: null, index: 0 }),
    onPageAppended: (count) => {
      setPageCount(count);
      setPageIndex(count - 1);
    },
    wrapRef,
  });
  const {
    backgroundPath,
    setBackgroundPath,
    pageAsk,
    answerPdfPages,
    onRemovePageBackground,
    onAddFigure,
    onInsertPage,
  } = media;

  /**
   * What happens when the page changes (§use-ink-page-lifecycle): the
   * background and the figures the render reads out of the text layer, and
   * the page the worker is told to load.
   */
  useInkPageLifecycle({
    send,
    fetchBlob: deps.assets.fetchBlob,
    noteBody: () => noteBody().body,
    pageIndex,
    pageCount,
    reload,
    pagesRef,
    metaRef,
    textPagesRef,
    setStrokes,
    setSelection,
    setBackgroundPath,
    setFigures,
    setFigureControls,
    takePendingControls: figureState.takePendingControls,
    seamless,
    sheetHeight: pageSize.height,
    boardSize: board?.size,
    requestModel,
    recognitionReset: recognition.reset,
    // The recognition hook's own `useCallback`s, stable by contract, so the
    // load effect does not re-run on a fresh render's wrapper identity.
    recognitionOnModelLoaded: recognition.onModelLoaded,
  });

  /**
   * The host's layout wiring (§use-ink-layout): the palette kept in step with
   * the theme, the worker's viewport told where the page is, the pane
   * measured, and the rail's scroll watched for a page flip.
   */
  const { ensurePageAt, goToPage: flipToPage, pageSlotAt } = useInkLayout({
    send,
    backend: pen.backend,
    canvasRef,
    sheetRef,
    scrollRef,
    scale,
    view,
    pageSize,
    pageIndex,
    pageCount,
    flushSave,
    setPageIndex,
    setContainerWidth,
    setView,
    setPalette,
    sessionActive: penSessionActive,
    seamless,
  });

  // `backend` so a renderer that came up later is told too.
  useEffect(() => send({ type: "seamless", on: seamless }), [pen.backend, send, seamless]);

  // A flowing note grows as it is written on: once its last sheet holds ink, a blank sheet follows.
  useEffect(() => {
    if (seamless && wantsSheetAfter(strokesMap?.get(pageCount - 1))) ensurePageCount(pageCount + 1);
  }, [ensurePageCount, pageCount, seamless, strokesMap]);

  /** A figure let go of after a move: kept on its page, or moved to the one it was dropped on. */
  const onFigureDrop = useFigureDrop({
    state: figureState,
    textPagesRef,
    sheetRef,
    scale,
    pageSize,
    pageIndex,
    pageSlotAt,
    goToPage: flipToPage,
  });

  /*
   * The native shell's ink overlay, when there is one (§use-ink-native-overlay):
   * the bridge that inks over the page itself and hands each finished stroke
   * back, kept told where the page is and what the pen looks like.
   */
  useInkNativeOverlay({
    canvasRef,
    scrollRef,
    sheetRef,
    tool: tool === "highlighter" ? "highlighter" : "pen",
    colour,
    nib,
    palette,
    scale,
    session: pen.session,
    penOnly: pen.penOnly,
    handedness: hand,
    pageIndex: workerPage,
    cursorMode: cursorMode || !canInk || boxTool,
  });

  /** A recognised page becomes the worker's page, the column's lines and the body's text. */
  const { recognise, onAccept } = recognition;

  /**
   * The page as a PNG download, the page on paper, and the page as vectors.
   *
   * The blob comes from the worker's offscreen target, never a readback of the
   * live canvas (§6.2.12). Printing uses that raster, not the DOM: the canvas is
   * a viewport-sized window onto the sheet (§6.2.14), so a screen print crops.
   * The files are named by the note's title.
   */
  const { onExportPng, onPrint, onExportSvg, printDoc, closePrint } = usePageExport({
    requestExport,
    requestModel,
    noteId,
    title,
    pageIndex,
    textPages: textPagesRef,
    pageSize,
    palette,
    fetchBlob: deps.assets.fetchBlob,
    pageTexts: flowedTextRef,
    pageCount,
    savedStrokes: strokesMap,
    seamless,
    root: wrapRef,
    scale,
    paper,
    onError: setUnavailable,
  });

  // Both image layers of the sheet, from the one module that knows both stores: the
  // figures placed on the page, and the inline images the text layer's markdown pass
  // renders (`paperimg:` is a paper's figure, and a paper's Notes tab is the same sheet).
  const { figureUrls, resolveImageSrc } = useInkSheetImages({
    figures,
    pages: textPagesRef,
    key: textPagesRef.current.join("␞"),
    deps,
    paperId,
  });
  // `[[title]]` on the sheet renders as a link, as the Read view's does.
  const { resolveWikilink } = useWikilinkNavigation();

  /** The bar's image button: a figure, of which a page may hold any number. */
  const onAddImageToCurrentPage = useCallback(() => imageInputRef.current?.click(), []);
  // Stable so the memoised page field skips pen-move renders (input budget).
  const onGoToPageNumber = useCallback((n: number) => goToPage(n - 1), [goToPage]);

  /** The file the image picker produced: a figure on the page it was picked for. */
  const fileHandlersRef = useRef<InkFileHandlers>({ onPageFile: () => {}, onImageFile: () => {} });
  fileHandlersRef.current = { onPageFile: (file) => void onInsertPage(file), onImageFile: (file) => void onAddFigure(file) };

  const { onLasso, onMoveSelection, onDragSelection, onDeleteSelection, onCopyAsText, onCopyStrokes } =
    useInkSelection({
      send,
      scheduleSave,
      selection,
      setSelection,
      setSelectionBounds,
      requestModel,
      sheetInk,
      pageSize,
      sheetOriginY,
      wrapRef,
      onError: setUnavailable,
    });

  /** Pan, pinch, erase, undo, redo (§use-ink-edit-actions). */
  const { onPan, onPinch, onErase: onWorkerErase, onUndo, onRedo } = useInkEditActions({
    send,
    scheduleSave,
    scrollRef,
    setZoom,
    project,
    takeStep: pageHistory.take,
    restoreFigures: figureState.restoreFigures,
  });
  // The sheet hands the eraser its own space; the worker's page is the whole note.
  const onErase = useCallback(
    (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const dy = sheetOriginRef.current;
      onWorkerErase({ x: from.x, y: from.y + dy }, { x: to.x, y: to.y + dy });
    },
    [onWorkerErase],
  );
  // The worker's box is on its one page; the sheet draws it in its own space.
  const sheetSelectionBounds = useMemo(
    () =>
      selectionBounds && sheetOriginY !== 0
        ? ([selectionBounds[0], selectionBounds[1] - sheetOriginY, selectionBounds[2], selectionBounds[3] - sheetOriginY] as const)
        : selectionBounds,
    [selectionBounds, sheetOriginY],
  );

  /**
   * The keyboard and the wheel (§use-ink-shortcuts): tools, undo, recognise,
   * print and export, the selection, and the zoom a ⌘/Ctrl wheel asks for.
   */
  useInkShortcuts({
    send,
    onUndo,
    onRedo,
    setTool,
    onCursor: enterCursor,
    onColourChange,
    selectionCount: selection.length,
    clearSelection: () => setSelection([]),
    onDeleteSelection,
    recognise: () => void recognise(),
    onPrint: () => void onPrint(),
    onExportPng: () => void onExportPng(),
    onExportSvg: () => void onExportSvg(),
    scrollRef,
    setZoom,
  });

  // The text as shown, flowed across pages (§ink-text-flow); a flowing note's sheets already fit.
  const flowedText = useSheetTextPages(
    flowingSheets ?? textPagesRef.current,
    pageCount,
    pageSize,
    scale,
    ensurePageCount,
  );
  const pureText = flowedText[pageIndex] ?? "";
  flowedTextRef.current = flowedText;

  const lines: readonly RecognisedLine[] = recognised?.lines ?? [];

  const boardView: InkBoardView = {
    scale,
    pointer: cursorMode && !boxTool,
    boxTool,
    leaveBoxTool: () => setBoxTool(false),
  };
  // A board opens on its middle, once its size has come back from the worker.
  const boardCentred = useRef(false);
  const boardSize = board?.size;
  useEffect(() => {
    const pane = scrollRef.current;
    if (!boardSize || boardCentred.current || !canInk || !pane || pageSize.width !== boardSize) return;
    boardCentred.current = true;
    const { left, top } = boardCentre(pane);
    pane.scrollTo({ left, top });
  }, [boardSize, canInk, pageSize.width, scale]);
  const confidence = recognised?.confidence ?? 0;

  return (
    <div
      ref={wrapRef}
      className={`ink-wrap${showTextLayer ? "" : " ink-text-hidden"}`}
      // Focusable but not a tab stop: the pane takes focus when it is clicked,
      // which is what a paste is aimed at and what the keyboard shortcuts above
      // already assume. A focusable thing inside it — a selected figure's
      // frame — takes the focus itself, so its own keys (copy, cut, nudge)
      // reach it: the frame cancels the pointer's default, which would
      // otherwise have focused it.
      tabIndex={-1}
      onPointerDownCapture={(event) => {
        const own = (event.target as Element).closest<HTMLElement>("[tabindex]");
        (own ?? wrapRef.current)?.focus({ preventScroll: true });
      }}
    >
      <InkFileInputs
        pdfInputRef={pdfInputRef}
        imageInputRef={imageInputRef}
        handlersRef={fileHandlersRef}
      />
      <ToolbarSlot>
        <InkBar
          tool={tool}
          colour={colour}
          width={width}
          highlighterWidth={highlighterWidth}
          page={pageIndex + 1}
          pages={Math.max(pageCount, 1)}
          penOnly={pen.penOnly}
          hand={hand}
          backend={pen.backend}
          busy={recognising}
          progress={progress}
          canUndo={pageHistory.canUndo || Boolean(board?.history?.canUndo)}
          canRedo={pageHistory.canRedo || Boolean(board?.history?.canRedo)}
          showTextLayer={showTextLayer}
          onToggleTextLayer={() => setShowTextLayer((prev) => !prev)}
          pageless={Boolean(board)}
          selectActive={cursorMode && !boxTool}
          onSelect={() => {
            setBoxTool(false);
            enterCursor();
          }}
          selectPointer
          onTextBox={board ? () => setBoxTool(true) : undefined}
          insertTool={boxTool ? "text" : null}
          onTool={(next) => {
            setBoxTool(false);
            if (next !== "lasso" && selection.length > 0) {
              send({ type: "select-clear" });
              setSelection([]);
            }
            setTool(next);
          }}
          onColour={onColourChange}
          onWidth={widths.onWidth}
          onHighlighterWidth={widths.setHighlighterWidth}
          onPenOnly={pen.setPenOnly}
          onHand={setHand}
          paper={paper}
          onPaper={setPaper}
          onRecognise={() => void recognise()}
          onPrint={() => void onPrint()}
          onExportPng={() => void onExportPng()}
          onExportSvg={() => void onExportSvg()}
          onUndo={() => {
            if (!board?.history?.undo()) onUndo();
          }}
          onRedo={() => {
            if (!board?.history?.redo()) onRedo();
          }}
          onAddPage={onAddPage}
          onAddImage={onAddImageToCurrentPage}
          takesPictureDrops
          hasPageBackground={Boolean(backgroundPath)}
          onRemovePageBackground={() => void onRemovePageBackground()}
          onInsertPage={() => pdfInputRef.current?.click()}
          onPrevPage={() => goToPage(pageIndex - 1)}
          onNextPage={() => goToPage(pageIndex + 1)}
          onGoToPage={onGoToPageNumber}
          zoom={zoom}
          onZoom={centredZoom}
          pageGap={pageGap}
          onPageGap={setPageGap}
          moreSections={board?.moreSections}
        >
          {board?.barEnd}
        </InkBar>
      </ToolbarSlot>
      {process.env.NODE_ENV !== "production" && (
        <InkTuningPanel backend={pen.backend} delegating={pen.delegating} />
      )}
      <InkStoreAlert message={loadError} />
      {/* The rail: continuous multi-page scroll with background active page switching. */}
      <InkRail
        scrollRef={scrollRef}
        // A flowing note's seams are guides on one surface: sheets abut.
        pageGap={seamless ? 0 : pageGapPx(pageGap)}
        seamless={seamless}
        pageIndex={pageIndex}
        pageCount={pageCount}
        pageSize={pageSize}
        scale={scale}
        paper={page.paper}
        pages={pagesRef.current}
        ghosts={ghostImages}
        strokesMap={strokesMap}
        textPages={textPagesRef.current}
        flowedText={flowedText}
        figureUrls={figureUrls}
        resolveImageSrc={resolveImageSrc}
        resolveWikilink={resolveWikilink}
        palette={palette}
      >
        <InkPage
          pageIndex={pageIndex}
          pageSize={pageSize}
          sheetRef={sheetRef}
          view={view}
          scale={scale}
          paper={page.paper}
          tool={tool}
          cursorMode={cursorMode || !canInk || boxTool}
          cursorPans={Boolean(board)}
          loading={!canInk}
          ink={{ hex: readyCore().paletteHex(palette, colour), diameterPx: nib * scale }}
          project={project}
          penHandlers={penHandlers}
          canvasRef={canvasRef}
          onErase={onErase}
          onLasso={onLasso}
          selectionBounds={sheetSelectionBounds}
          selectionActions={<InkSelectionChip count={selection.length} onCopy={() => void onCopyStrokes()} onCopyAsText={() => void onCopyAsText()} onDelete={onDeleteSelection} />}
          onMoveSelection={onMoveSelection}
          onDragSelection={onDragSelection}
          penOnly={pen.penOnly}
          penSeen={pen.penSeen}
          onPan={onPan}
          onPinch={onPinch}
          // A file dropped on the sheet lands where it was dropped: an image
          // becomes a figure at the pointer, a PDF still becomes the page's
          // background, because its raster is a page.
          onDropFile={(file, at) => void onAddFigure(file, at ?? undefined)}
          figures={figures}
          editingFigure={figureControls}
          onFigureChange={onFigureChange}
          onFigureActivate={(index) => setFigureControls(index)}
          onFigureDrop={onFigureDrop}
          // A board is one page: a press anywhere on it is on it.
          ensurePage={board ? undefined : ensurePageAt}
          penActive={penSessionActive}
          seamless={seamless}
          below={
            <>
              {/* The page's image, as the rail's static slot draws it: the live
                  sheet sits over that slot, so without its own copy a PDF page
                  vanished the moment it became the page being written on. */}
              {ghostImages.get(pageIndex) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="ink-ghost-image"
                  src={ghostImages.get(pageIndex)}
                  alt=""
                  draggable={false}
                />
              ) : null}
              <InkFigures
                figures={figures}
                scale={scale}
                imageUrls={figureUrls}
                activeIndex={figureControls}
              />
              {/* After the figures, so typed text is not hidden under one (DA-101). */}
              <InkSheetTextUnderlay
                text={pureText}
                scale={scale}
                resolveImageSrc={resolveImageSrc}
                resolveWikilink={resolveWikilink}
              />
              <InkPageInk
                strokes={sheetStrokes}
                pageSize={pageSize}
                palette={palette}
                hidden={hiddenInk}
                scale={scale}
              />
              {/* The neighbours' strokes that run onto this sheet: the live
                  sheet covers its slot, which would draw them otherwise. */}
              {seamless ? (
                <InkPageInk
                  strokes={seamOverflowInto(strokesMap, pageIndex, pageSize.height)}
                  pageSize={pageSize}
                  palette={palette}
                  scale={scale}
                />
              ) : null}
            </>
          }
          above={
            <>
              <InkActiveFigureEditor
                state={figureState}
                scale={scale}
                pageSize={pageSize}
                imageUrls={figureUrls}
                noteId={noteId}
                onDrop={onFigureDrop}
              />
              {board ? (
                <InkBoardLayer view={boardView}>{board.layer(boardView)}</InkBoardLayer>
              ) : null}
            </>
          }
        />
      </InkRail>
      <InkTextLayer
        lines={lines}
        confidence={confidence}
        progress={progress}
        unavailable={unavailable}
        onAccept={onAccept}
        rawText={pureText}
      />
      {/* The page-list question is the only one left standing at the pane's
          edge: an image is a figure now, of which a page may hold any number,
          so there is no replace-or-new-page question to ask about one. */}
      {pageAsk ? (
        <PromptDialog
          title="Which pages?"
          body={`This PDF has ${pageAsk.count} pages. Each one imported becomes a page of its own.`}
          label="Pages (a number, a list like 1,3-5, or all)"
          initialValue="all"
          confirmLabel="Import these pages"
          validate={(value) => readyCore().pageListProblem(value, pageAsk.count)}
          onConfirm={(value) => answerPdfPages(readyCore().selectedPdfPages(value, pageAsk.count))}
          onClose={() => answerPdfPages(null)}
        />
      ) : null}
      {printDoc ? (
        <InkPrintPreview html={printDoc.html} title={printDoc.title} onClose={closePrint} />
      ) : null}
    </div>
  );
}
