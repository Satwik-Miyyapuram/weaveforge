"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { errorMessage, type ReaderAnnotationType, type FigureTarget } from "@weaveforge/core";
import type { DocumentSearchMatch, ReaderPageSize, TextSelectionRange, AnchorConfidence } from "@weaveforge/wasm";
import { readyCore, typedCore } from "@/lib/rust-core";
import { readStored, readStoredJson, writeStored, writeStoredJson } from "@/lib/safe-storage";
import { usePersistedState } from "@/lib/hooks/parts";
import {
  clampReaderPage,
  parseStoredReaderView,
  readerViewKey,
} from "../../application/reader-view-state";
import { useNarrowWidth } from "./use-narrow-width";
import type { InkColour, ReaderAnnotation } from "@weaveforge/core";
// The ink note's own bar, palette and nibs: the reader draws no toolbar of its
// own. See `use-pen-prefs.ts` for how the two tool vocabularies line up.
import {
  InkBar,
  InkPrintPreview,
  InkSelectionChip,
  setToolColour,
  setToolQuickSlot,
  setWidthForColour,
  type ToolColourId,
  useToolColours,
  widthInForce,
} from "@/features/ink";
import { PAPER_INK_PALETTE } from "@/features/ink/render/resolve-ink-colour";
import type { InkPalette } from "@/features/ink/render/parts-1";
import { useReaderPrint } from "./use-reader-print";
import { getContainer } from "@/bootstrap";
import {
  pageSpanFromSelection,
  selectionRangeFromDom,
  startOffsetInTextLayer,
} from "../../application/parts-1";
import {
  bucketAnnotationsByPage,
  draftFromTextSelection,
  draftPicture,
  draftTextBox,
  listedAnnotations,
  textBoxFromRect,
} from "@weaveforge/wasm";
import {
  type PagePress,
  type ReaderCreateTool,
} from "../../application/parts";
import { ReaderSearchBar } from "../reader-search-bar";
import { ReaderOutline } from "../reader-outline";
import { AnnotationOverlay, type TextEdit } from "../annotation-overlay";
import { AnnotationSidebar } from "../annotation-sidebar";
import { SelectionCreateBar, boxAnchor, selectionAnchor, type SelectionAnchor } from "../selection-create-bar";
import { MarkPopover } from "../mark-popover";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { leaveAfterFlush } from "@/lib/desktop/close-flush";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { usePaneTabShown } from "@/lib/hooks/use-pane-focused";
import { FocusGlyph } from "@/components/focus-glyph";
import { ToolbarSlot } from "@/components/toolbar-slot";
import { DraftShapeOverlay, MARGIN_PIN_HEIGHT, PageMargin, SafeExternalLink } from "./overlays";
import { NoteSheet } from "./note-sheet";
import { PdfInkPen } from "./pdf-ink-pen";
import { pdfPenMounts, pdfPenPages } from "../../application/pdf-ink-pen";
import { readWritingPage, writeWritingPage } from "./writing-page";
import { pageScrollStep, scrollTopFor, trackerFollows, type PageScrolled } from "./page-scroll-target";
import { hasSidePanel } from "./side-panel";
import { ContributedSidePanels } from "@/components/contributed-ui";
import { canvasSize } from "./canvas-size";
import { sameOnScreen } from "./render-order";
import { multiplyTransform } from "./pdf-text-layer";
import { collectPageSelectionRects, type ClientBox } from "./selection-rects";
import { pageViewport } from "@/lib/pdf-viewport";
import { layoutMarginNotes } from "../../application/parts-2";
import { useAnnotationContext } from "./use-annotation-context";
import { useAnnotationActions } from "./use-annotation-actions";
import { usePdfRendering } from "./use-pdf-rendering";
import { usePdfPageWindow } from "./use-pdf-page-window";
import { usePagePointer } from "./use-page-pointer";
import { usePdfPictures } from "./use-pdf-pictures";
import { usePenTextSelect } from "./use-pen-text-select";
import { useTextSelectionPaint } from "./use-text-selection-paint";
import { useReaderGestures } from "../use-reader-gestures";
import { useInkUndo } from "./use-ink-undo";
import { usePenPrefs, barToolFor, inkCursorFor, readerToolFor } from "./use-pen-prefs";
import { colourToolFor, markColourTool, rememberRecolour, rememberToolColour } from "./colour-tools";
import { useReaderReferences } from "./use-reader-references";
import { ReferencePopoverHost } from "./reference-popover-host";
import { CitationTextLayer } from "./citation-text-layer";
import { FindMarks, FindOverlay } from "../find-overlay";
import { findMarkPages } from "./find-mark-pages";
import { pageTextItems } from "./text-content-cache";
import { TargetHighlightOverlay } from "./target-highlight-overlay";
import { ownsReaderFocus, pointerFocusTarget } from "./reader-focus";
import { readerPasteImage } from "./reader-paste";
import { ReferencesPanel } from "../references-panel";

import type {
  JumpState,
  PdfReaderProps,
  TextItemGeometry,
} from "./types";
import {
  EMPTY_ANNOTATIONS,
} from "./constants";
import {
  buildPageText,
  pageScopedLocus,
} from "./pdf-document";
import { isMacPlatform } from "@/lib/parts";
import { Button, IconButton } from "@/components/button";
import { RowButton, Swatch, ToolButton } from "@/components/controls";
import { ViewSwitch } from "@/components/view-switch";
import { useRovingToolbar } from "@/lib/hooks/use-roving-toolbar";

/**
 * Pages that mount text-layer overlays (`CitationTextLayer`, `FindOverlay`):
 * every currently visible page plus a `±2` buffer around `currentPage`.
 * Offscreen pages have no rendered text layer, so keeping overlays bounded
 * avoids hundreds of idle MutationObservers and listeners on large PDFs.
 */
export function pdfOverlayPages(
  penPages: ReadonlySet<number>,
  currentPage: number,
  numPages: number,
): Set<number> {
  const pages = new Set<number>(penPages);
  for (let delta = -2; delta <= 2; delta++) {
    const p = currentPage + delta;
    if (p >= 1 && p <= numPages) pages.add(p);
  }
  return pages;
}

/**
 * Memoised outside `PdfReader` so pen moves / frequent reader re-renders do not
 * re-set `type`/`accept` on the hidden `<input>` (`.agents/ui-layers.md`).
 */
const HiddenPictureInput = memo(function HiddenPictureInput({
  inputRef,
  onPick,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  onPick: (file: File) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) onPick(file);
      }}
    />
  );
});

export function PdfReader({
  url,
  originalUrl,
  locus,
  page,
  annotations = [],
  contentHash = "",
  paperTitle = "Paper",
  viewOnly = false,
  quotationTypes,
  paperId,
  onAnnotationsChange,
  onActivity,
  onSourceFailure,
  inkRail = false,
  toolbarExtra,
}: PdfReaderProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const chromeRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<JumpState>({ status: locus ? "searching" : "idle" });
  // Remembered across papers and visits (P11): the tab the reader was left on.
  const [activeSideTab, setActiveSideTab] = usePersistedState<"outline" | "references" | "annotations">(
    "reader.sidebar.tab",
    "annotations",
  );
  const [searchOpen, setSearchOpen] = useState(false);
  /** Phones: which folded part of the chrome is open. */
  const [phonePanel, setPhonePanel] = useState<"none" | "search" | "more">("none");
  const [find, setFind] = useState<{ matches: DocumentSearchMatch[]; active: number }>({ matches: [], active: -1 });
  const [flashPage, setFlashPage] = useState<number | null>(null);
  const [captionTarget, setCaptionTarget] = useState<FigureTarget | null>(null);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [pickedTool, setCreateTool] = useState<ReaderCreateTool>("select");
  // Each tool keeps its own colour and five quick colours on this device, shared
  // with the ink note. Colours are the ink note's names; `hexOf` below turns one
  // into the hex a stored annotation carries.
  const toolColours = useToolColours();
  // The pen bar, once up, is the tool picker: what it holds is what draws. Its
  // choices persist per user (`usePenPrefs`), the PDF toolbar's do not.
  const [penOpen, setPenOpen] = useState(inkRail);
  const [sidePref, setSidePref] = useState(readSideCollapsed);
  // A narrow reader (a split pane) starts with the side column on its rail: beside the page it left the page
  // 0-24px wide, and stacked under it in a short pane neither was usable. Opening it there lasts for this
  // reader only, so the stored choice stays the wide reader's.
  const narrow = useNarrowWidth(rootRef);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const sideCollapsed = narrow ? !narrowOpen : sidePref;
  const setSideFolded = useCallback(
    (folded: boolean) => {
      if (narrow) return setNarrowOpen(!folded);
      writeSideCollapsed(folded);
      setSidePref(folded);
    },
    [narrow],
  );
  // The annotate pill is one tab stop; arrows walk its tools (DA-120).
  const roving = useRovingToolbar();
  // The writing page beside each PDF page is a setting, not the pen's: when it
  // followed the pen, every time the pen came out the pages halved and the
  // layout jumped from one page to two and back.
  // Read before the first render, so the fit never starts at the other width and jumps.
  const [writingPageSetting, setWritingPage] = useState(readWritingPage);
  // Nothing gets written on a view-only PDF, so it never has the writing page.
  const writingPage = writingPageSetting && !viewOnly;
  const toggleWritingPage = useCallback((on: boolean) => {
    writeWritingPage(on);
    setWritingPage(on);
  }, []);
  const toggleSide = () => setSideFolded(!sideCollapsed);
  const selectSideTab = useCallback(
    (tab: "outline" | "references" | "annotations") => {
      if (sideCollapsed) {
        setActiveSideTab(tab);
        setSideFolded(false);
      } else if (activeSideTab === tab) setSideFolded(true);
      else setActiveSideTab(tab);
    },
    [activeSideTab, sideCollapsed, setSideFolded, setActiveSideTab],
  );
  useEffect(() => setPenOpen(inkRail), [inkRail]);
  const pen = usePenPrefs();
  const createTool: ReaderCreateTool = penOpen ? pen.prefs.tool : pickedTool;
  /**
   * The ink colour as a stored annotation's hex: always the Paper palette, since the page under the mark
   * is white (docs/building/ink-colours.md).
   */
  const inkPalette: InkPalette = PAPER_INK_PALETTE;
  const hexOf = (colour: InkColour) => readyCore().paletteHex(inkPalette, colour);
  /** The tool whose colour the create actions draw with right now. */
  const colourTool = colourToolFor({ penOpen, penTool: pen.prefs.tool, pickedTool });
  const drawColour = toolColours[colourTool].colour;
  const quickColours = toolColours[colourTool].quick;
  const quickHexes = quickColours.map(hexOf);
  const createColor = hexOf(drawColour);
  const setQuickColour = (slot: number, colour: InkColour) => setToolQuickSlot(colourTool, slot, colour);
  /** Highlight and underline share the same active colour from the toolbar. */
  const highlightHex = hexOf(toolColours.highlight.colour);
  const underlineHex = highlightHex;
  /** The swatches a mark is recoloured from: highlight and underline share one palette. */
  const markQuickHexes = (type: string) =>
    toolColours[type === "underline" ? "highlight" : markColourTool(type)].quick.map(hexOf);
  /** The nib in PDF points, from the note's 0.1 mm — one nib set for both surfaces. */
  // A quick colour can carry its own nib; without one, the reader's saved width applies.
  const inkWidth = widthInForce(toolColours.pen, pen.prefs.width);
  const markerWidth = widthInForce(toolColours.highlighter, pen.prefs.highlighterWidth);
  const penWidth = readyCore().inkNoteWidthToPdfPoints(inkWidth);
  // Focus, the workspace's way (`F11`): the paper and nothing else. Per
  // session, not persisted — a reader that reopens with every control hidden
  // looks broken, not focused.
  const [focus, setFocus] = useState(false);
  const toggleFocus = useCallback(() => setFocus((current) => !current), []);
  const pictureInput = useRef<HTMLInputElement>(null);
  const fetchPicture = useCallback((path: string) => getContainer().papers.fetchImageBlob(path), []);
  useEffect(() => {
    const root = document.documentElement;
    if (focus) root.dataset.readerFocus = "";
    else delete root.dataset.readerFocus;
    // The desktop shell's own chrome — menu bar, title bar — goes with it.
    desktop()?.setWindowFocus?.(focus);
    return () => {
      delete root.dataset.readerFocus;
      desktop()?.setWindowFocus?.(false);
    };
  }, [focus]);
  const [pendingCreate, setPendingCreate] = useState<{
    pageNumber: number;
    quote: string;
    selection: TextSelectionRange;
    exactRects?: number[][];
    nextPageRects?: number[][];
    /** Where the popover sits: the selection's box, in the scroller's content. */
    at: SelectionAnchor;
  } | null>(null);
  const clearPendingCreate = useCallback(() => setPendingCreate(null), []);
  const { reportSections, pinsByKey, applyPin, backlinkHits } = useAnnotationContext(
    paperId,
    annotations,
  );
  const actions = useAnnotationActions({
    paperId,
    onAnnotationsChange,
    onActivity,
    applyPin,
    setSelectedAnnId,
    clearPendingCreate,
  });
  const {
    annError,
    setAnnError,
    createBusy,
    pinLocal,
  } = actions;
  // Every local write goes through the undo stack, in read mode and ink mode.
  const inkUndo = useInkUndo(actions, annotations);
  const { persistDraft, removeLocal, removeMany, saveAnchor, updateLocal, reset: resetInkUndo } = inkUndo;
  useEffect(() => resetInkUndo(), [url, resetInkUndo]);
  // Ctrl+Z/Y, Ctrl+F and Delete on the window, so they answer after a click on
  // the page or a rail button; skipped when focus sits in another pane.
  const canCreate = Boolean(paperId && onAnnotationsChange);

  /** Stable identity so a memoised page overlay is not re-rendered by a new closure. */
  const selectAnnotation = useCallback((id: string) => setSelectedAnnId(id), []);
  // Bucket once per annotation change rather than rescanning the whole list in
  // every page's overlay on every zoom, scroll, and rotation.
  const annotationsByPage = useMemo(() => bucketAnnotationsByPage(annotations), [annotations]);
  const listed = useMemo(() => listedAnnotations(annotations), [annotations]);
  // Mock B: each note with words is a numbered pin in the margin, numbered in list order.
  const noted = useMemo(() => listed.filter((a) => a.comment.trim()), [listed]);
  const pinNumbers = useMemo(() => new Map(noted.map((a, i) => [a.id, i + 1])), [noted]);
  const textAnnotationsCount = useMemo(
    () => annotations.filter((a) => Boolean(a.text?.trim())).length,
    [annotations],
  );

  /**
   * The annotations to paint on one page, with the dragged mark offset at paint time.
   */
  /** The writing margin is as wide as the page it sits beside, on screen. */
  function marginWidth(pageNumber: number): number {
    const p = pageProjection(pageNumber);
    const across = p.rotation % 180 === 0 ? p.pageWidth : p.pageHeight;
    return Math.floor(across * p.scale);
  }

  function pageAnnotations(pageNumber: number): ReaderAnnotation[] {
    const list = annotationsByPage.get(pageNumber) ?? EMPTY_ANNOTATIONS;
    if (!movePreview) return list;
    const moving = new Set(movePreview.ids);
    return list.map((ann) => {
      if (!moving.has(ann.id)) return ann;
      const position = ann.anchor.zoteroPosition;
      if (!position?.paths?.length) return ann;
      return {
        ...ann,
        anchor: {
          ...ann.anchor,
          zoteroPosition: {
            ...position,
            paths: readyCore().translateInkPaths(position.paths, movePreview.dx, movePreview.dy),
          },
        },
      };
    });
  }

  const {
    viewport,
    containerRef,
    pdf,
    numPages,
    pageSize,
    pageTexts,
    pageItems,
    extractionDone,
    linksMeasured,
    releasePageItems,
    pageLinks,
    pageTextItemsFor,
    outline,
    error,
    openUrl,
    pageGeometries,
    suppressPageScroll: suppressPageScrollRef,
    renderPage,
    evictPage,
    evictCanvas,
    clearHighlights,
    pendingLocus: pendingLocusRef,
  } = usePdfRendering({
    url,
    originalUrl,
    locus,
    paperId,
    paperTitle,
    contentHash,
    initialPage: typeof page === "number" ? page + 1 : 1,
    onSourceFailure,
    setJump,
    pageShare: writingPage ? 0.5 : 1,
  });
  /** The cited locus last reached, so a reopen repaints its highlight without a new search. */
  const appliedMatch = useRef<{
    locus: NonNullable<PdfReaderProps["locus"]>;
    pageNumber: number;
    confidence: AnchorConfidence;
  } | null>(null);
  // The page and zoom this paper was left at (P5). A `?page=` or a locus in the
  // URL wins. Otherwise restore once the page count is known, then keep saving.
  const [viewReadyFor, setViewReadyFor] = useState<string | null>(null);
  const viewRestoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (!paperId || numPages < 1 || viewRestoredFor.current === paperId) return;
    viewRestoredFor.current = paperId;
    const explicit = typeof page === "number" || Boolean(locus);
    const saved = explicit
      ? null
      : parseStoredReaderView(readStoredJson<unknown>(readerViewKey(paperId), null));
    if (saved) {
      viewport.setPage(clampReaderPage(saved.page, numPages));
      if (saved.fit === "custom") viewport.setCustomScale(saved.scale);
      else if (saved.fit === "width") viewport.fitWidth();
      else viewport.fitPage();
    }
    setViewReadyFor(paperId);
  }, [paperId, numPages, page, locus, viewport]);
  useEffect(() => {
    if (!paperId || viewReadyFor !== paperId) return;
    writeStoredJson(readerViewKey(paperId), {
      page: viewport.page,
      fit: viewport.fit,
      scale: viewport.scale,
    });
  }, [paperId, viewReadyFor, viewport.page, viewport.fit, viewport.scale]);
  const sidePanel = hasSidePanel({ numPages, annotations: listed.length, canCreate });
  const scale = viewport.renderScale;
  const rotation = viewport.rotation;

  // Window-level shortcuts: Undo/Redo, Search, Delete annotation, Full-screen focus,
  // and Viewport zoom / navigation commands (Ctrl++, Ctrl+-, Ctrl+0, +, -, etc.)
  const screenActive = useScreenActive();
  const screenActiveRef = useRef(screenActive);
  screenActiveRef.current = screenActive;
  const keysRef = useRef({
    inkUndo,
    removeLocal,
    selectedAnnId,
    annotations,
    canCreate,
    viewport,
    numPages,
    focus,
    toggleFocus,
    setFocus,
    setSearchOpen,
  });
  keysRef.current = {
    inkUndo,
    removeLocal,
    selectedAnnId,
    annotations,
    canCreate,
    viewport,
    numPages,
    focus,
    toggleFocus,
    setFocus,
    setSearchOpen,
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || typedCore().isEditableReaderTarget(event.target)) return;
      if (!ownsReaderFocus(document.activeElement, document.body, [rootRef.current, chromeRef.current], screenActiveRef.current)) return;
      const k = keysRef.current;
      const key = event.key.toLowerCase();
      const mod = (event.ctrlKey || event.metaKey) && !event.altKey;

      if (event.key === "F11" && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        k.toggleFocus();
        return;
      }
      if (event.key === "Escape" && k.focus) {
        event.preventDefault();
        k.setFocus(false);
        return;
      }
      if (mod && (key === "z" || key === "y")) {
        event.preventDefault();
        void (key === "y" || event.shiftKey ? k.inkUndo.redo() : k.inkUndo.undo());
        return;
      }
      if (mod && key === "f" && !event.shiftKey) {
        event.preventDefault();
        k.setSearchOpen((prev) => !prev);
        return;
      }
      if ((event.key === "Delete" || event.key === "Backspace") && k.selectedAnnId && k.canCreate) {
        const selected = k.annotations.find((a) => a.id === k.selectedAnnId);
        if (selected?.origin !== "local") return;
        event.preventDefault();
        setSelectedAnnId(null);
        void k.removeLocal(selected.id);
        return;
      }

      const command = readyCore().readerKeyboardCommand({
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        fromEditable: typedCore().isEditableReaderTarget(event.target),
      });
      if (!command) return;
      event.preventDefault();
      switch (command.type) {
        case "zoom_in":
          k.viewport.zoomIn();
          break;
        case "zoom_out":
          k.viewport.zoomOut();
          break;
        case "fit_width":
          k.viewport.fitWidth();
          break;
        case "rotate":
          k.viewport.rotateClockwise();
          break;
        case "page_home":
          k.viewport.setPage(1);
          break;
        case "page_end":
          k.viewport.setPage(k.numPages);
          break;
        case "page_delta":
          k.viewport.setPage(k.viewport.page + command.delta);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /**
   * Ctrl+V of an image lays it on the page in view, only while the reader owns focus and the paste is
   * not aimed at a text field.
   */
  const addPictureRef = useRef(addPicture);
  addPictureRef.current = addPicture;
  const canPasteRef = useRef(canCreate);
  canPasteRef.current = canCreate;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const file = readerPasteImage(event, {
        canCreate: canPasteRef.current,
        editableTarget: typedCore().isEditableReaderTarget(event.target),
        ownsFocus: ownsReaderFocus(document.activeElement, document.body, [rootRef.current, chromeRef.current], screenActiveRef.current),
      });
      if (!file) return;
      event.preventDefault();
      void addPictureRef.current(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  /** The page's pointer, from `inkCursorFor` (shared with ink notes); the pointer tool is left alone. */
  const nibPoints = createTool === "highlighter" ? readyCore().inkNoteWidthToPdfPoints(markerWidth) : penWidth;
  const pageCursor = canCreate
    ? inkCursorFor(createTool, { hex: createColor, diameterPx: nibPoints * scale })
    : undefined;

  /**
   * Ink is editable only in ink mode; otherwise the pointer goes to the page's text, so a drag selects.
   */
  const inkEditable = penOpen;

  const {
    penSeen,
    draftShape,
    movePreview,
    isMovingInk,
    lassoPath,
    lassoPage,
    lassoed,
    clearLasso,
    cancelStroke,
    endInkGroup,
    pendingTextBox,
    setPendingTextBox,
    pageProjection,
    persistInkStroke,
    registerPenCancel,
    onPagePointerDown,
    onPagePointerMove,
    onPagePointerUp,
    onPagePointerLeave,
    onPagePointerCancel,
  } = usePagePointer({
    canCreate,
    createTool,
    createColor,
    inkEditable,
    selectedAnnId,
    pageSize,
    scale,
    rotation,
    pageGeometries,
    annotations,
    annotationsByPage,
    persistDraft,
    removeLocal,
    saveAnchor,
    inkUndoSteps: inkUndo.steps,
  });

  // Select and the Insert tools work on the paper, not with the pen, so
  // picking one puts the pen away first.
  const putPenAway = (tool: ReaderCreateTool) => {
    endInkGroup();
    if (penOpen) {
      setPenOpen(false);
      syncPenParam(false);
    }
    setCreateTool(tool);
  };
  const pictures = usePdfPictures({
    canCreate,
    createTool,
    scale,
    rotation,
    pageSize,
    pageGeometries,
    annotations,
    annotationsByPage,
    saveAnchor,
    updateLocal,
    removeLocal,
  });
  usePenTextSelect(containerRef, canCreate && createTool === "select");
  useTextSelectionPaint(containerRef);

  // A text box is typed into where it sits: a new one as drawn, an old one tapped with the Text tool.
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const textEdit = useMemo((): { page: number; edit: TextEdit } | null => {
    if (pendingTextBox) {
      const { pageIndex, x, y, width = 120, height = 24 } = pendingTextBox;
      return { page: pageIndex + 1, edit: { id: null, rect: [x, y, x + width, y + height], text: "" } };
    }
    const ann = editingTextId ? annotations.find((a) => a.id === editingTextId) : undefined;
    const position = ann?.anchor.zoteroPosition;
    const rect = position?.rects?.[0];
    if (!ann || !position || !rect || rect.length < 4) return null;
    return {
      page: position.pageIndex + 1,
      edit: { id: ann.id, rect: [rect[0]!, rect[1]!, rect[2]!, rect[3]!], text: ann.text },
    };
  }, [pendingTextBox, editingTextId, annotations]);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const createColorRef = useRef(createColor);
  createColorRef.current = createColor;
  const commitText = useCallback(
    (text: string, rect?: [number, number, number, number]) => {
      if (pendingTextBox) {
        const { pageIndex, pageHeight, x, y, width, height } = pendingTextBox;
        setPendingTextBox(null);
        void persistDraft(
          draftTextBox({
            color: createColorRef.current,
            pageIndex,
            pageHeight,
            text,
            // The rect the box grew to while typing, else as it was drawn.
            ...(rect ? textBoxFromRect(rect) : { x, y, ...(width != null && height != null ? { width, height } : {}) }),
          }),
        );
        return;
      }
      const ann = annotationsRef.current.find((a) => a.id === editingTextId);
      setEditingTextId(null);
      if (ann && text.trim() !== ann.text) void updateLocal(ann.id, { text });
    },
    [pendingTextBox, setPendingTextBox, persistDraft, editingTextId, updateLocal],
  );
  const cancelText = useCallback(() => {
    setPendingTextBox(null);
    setEditingTextId(null);
  }, [setPendingTextBox]);
  // A mark tapped on the page, and where its popover sits; the list's selection raises none.
  const [markAt, setMarkAt] = useState<{ id: string; at: SelectionAnchor } | null>(null);
  const selectOnPage = useCallback(
    (id: string) => {
      setSelectedAnnId(id);
      const scroller = containerRef.current;
      const boxes = scroller ? [...scroller.querySelectorAll(`[data-ann-id="${CSS.escape(id)}"]`)] : [];
      if (!scroller || boxes.length === 0) return setMarkAt(null);
      const rects = boxes.map((el) => el.getBoundingClientRect());
      const left = Math.min(...rects.map((r) => r.left));
      const top = Math.min(...rects.map((r) => r.top));
      const union = new DOMRect(left, top, Math.max(...rects.map((r) => r.right)) - left, Math.max(...rects.map((r) => r.bottom)) - top);
      const at = boxAnchor(union, scroller);
      setMarkAt(at ? { id, at } : null);
    },
    [containerRef],
  );
  // Double-click edits a text box this reader owns.
  const editTextOnPage = useCallback(
    (id: string) => {
      const ann = annotations.find((a) => a.id === id);
      if (!canCreate || ann?.type !== "text" || ann.origin !== "local") return;
      setMarkAt(null);
      setSelectedAnnId(id);
      setEditingTextId(id);
    },
    [annotations, canCreate],
  );
  const markPopover = (() => {
    if (!markAt || markAt.id !== selectedAnnId) return null;
    const ann = annotations.find((a) => a.id === markAt.id);
    const actions = ann ? readyCore().markActions(ann) : null;
    if (!ann || !actions || !readyCore().markPopoverShown(ann, createTool)) return null;
    return { ann, actions, at: markAt.at };
  })();

  /**
   * The pinch: a transform while fingers are down (paint only), then one scale commit afterwards.
   * Mutates DOM transforms directly via `applyZoomPreviewDom` to avoid re-rendering the reader tree per frame.
   */
  const zoomPreviewRef = useRef<{
    factor: number;
    x: number;
    y: number;
  } | null>(null);
  /** The pages' boxes before the pinch scaled anything, measured once to stop drift. */
  const pinchBoxes = useRef(new Map<string, { left: number; top: number }>());

  /**
   * Show the pinch as a transform about its centre. Boxes are captured once before any transform:
   * measuring per frame reads already-scaled rects and the page drifts.
   */
  const applyZoomPreviewDom = useCallback(
    (preview: { factor: number; x: number; y: number } | null) => {
      zoomPreviewRef.current = preview;
      const scroller = containerRef.current;
      if (!scroller) return;
      const rows = scroller.querySelectorAll<HTMLElement>(".pdf-reader-page-row");

      if (!preview) {
        for (const row of rows) {
          row.style.transform = "";
          row.style.transformOrigin = "";
        }
        pinchBoxes.current.clear();
        return;
      }

      if (pinchBoxes.current.size === 0) {
        const scrollerBox = scroller.getBoundingClientRect();
        for (const row of rows) {
          const box = row.getBoundingClientRect();
          if (box.bottom < scrollerBox.top - 400 || box.top > scrollerBox.bottom + 400) continue;
          pinchBoxes.current.set(row.dataset.page ?? "", { left: box.left, top: box.top });
        }
      }

      const scrollerBox = scroller.getBoundingClientRect();
      const originX = scrollerBox.left + preview.x;
      const originY = scrollerBox.top + preview.y;
      for (const row of rows) {
        const box = pinchBoxes.current.get(row.dataset.page ?? "");
        if (!box) {
          row.style.transform = "";
          continue;
        }
        row.style.transformOrigin = `${originX - box.left}px ${originY - box.top}px`;
        row.style.transform = `scale(${preview.factor})`;
      }
    },
    [containerRef],
  );

  /** The size a page takes at a scale, rotation included. */
  const pageRenderSize = useCallback((size: ReaderPageSize, at: number, turn: number) => {
    const sideways = turn % 180 !== 0;
    // The same snapped size the paint gives the page box, so a page does not shift when it paints.
    const { cssWidth, cssHeight } = canvasSize(
      (sideways ? size.height : size.width) * at,
      (sideways ? size.width : size.height) * at,
      typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
    );
    return { width: cssWidth, height: cssHeight };
  }, []);

  /**
   * Give every page the size a scale means, at once, so a zoom does not blank and reflow page by page.
   * The old bitmap is stretched until pdf.js repaints it.
   */
  const resizePagesFor = useCallback(
    (at: number) => {
      const scroller = containerRef.current;
      if (!scroller) return;
      for (const row of scroller.querySelectorAll<HTMLElement>(".pdf-reader-page-row")) {
        const pageNumber = Number(row.dataset.page);
        // The text geometry carries the page's own size under other names; the
        // document's page size stands in for a page not measured yet.
        const geometry = pageGeometries.current.get(pageNumber);
        const size: ReaderPageSize | null = geometry
          ? { width: geometry.pageWidth, height: geometry.pageHeight }
          : pageSize;
        const box = row.querySelector<HTMLElement>(".pdf-reader-page");
        if (!size || !box) continue;
        const { width, height } = pageRenderSize(size, at, rotation);
        box.style.width = `${width}px`;
        box.style.height = `${height}px`;
        const bitmap = box.querySelector<HTMLElement>("img.pdf-reader-bitmap");
        if (bitmap) {
          bitmap.style.width = `${width}px`;
          bitmap.style.height = `${height}px`;
        }
      }
    },
    [containerRef, pageGeometries, pageRenderSize, pageSize, rotation],
  );

  /**
   * Every page takes the new scale at once, painted or not, so offsets stay right; the top page keeps
   * its place.
   */
  useLayoutEffect(() => {
    const scroller = containerRef.current;
    if (!scroller) return;
    const view = scroller.getBoundingClientRect();
    const rows = scroller.querySelectorAll<HTMLElement>(".pdf-reader-page-row");
    const top = [...rows].find((row) => row.getBoundingClientRect().bottom > view.top);
    const box = top?.getBoundingClientRect();
    const share = box && box.height > 0 ? (view.top - box.top) / box.height : 0;
    resizePagesFor(scale);
    if (!top || scroller.scrollTop === 0) return;
    scroller.scrollTop = top.offsetTop + share * top.offsetHeight;
  }, [scale, resizePagesFor, containerRef]);

  const suppressScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (suppressScrollTimerRef.current !== null) {
      clearTimeout(suppressScrollTimerRef.current);
      suppressScrollTimerRef.current = null;
    }
  }, []);

  /**
   * Commit a pinch: resize first, then restore the anchor by measuring the point within the page under it
   * (scaling the scroll offset drifts, since the pages are centred).
   */
  const commitZoom = useCallback(
    (factor: number, focusX: number, focusY: number) => {
      const scroller = containerRef.current;
      const before = viewport.renderScale;
      const applied = readyCore().clampScale(before * factor) / before;
      if (!Number.isFinite(applied) || applied === 1) {
        applyZoomPreviewDom(null);
        return;
      }
      /*
       * Suppress the reader's scroll-page-to-top rule, or it smooth-scrolls the zoom away from its anchor.
       * The timeout keeps a non-page-changing zoom from swallowing the next page change.
       */
      suppressPageScrollRef.current = true;
      if (suppressScrollTimerRef.current !== null) clearTimeout(suppressScrollTimerRef.current);
      suppressScrollTimerRef.current = setTimeout(() => {
        suppressScrollTimerRef.current = null;
        suppressPageScrollRef.current = false;
      }, 400);

      /*
       * Clear the preview transform first: a bounding rect reports the transformed box, so measuring under
       * it would scale twice.
       */
      for (const row of scroller?.querySelectorAll<HTMLElement>(".pdf-reader-page-row") ?? []) {
        row.style.transform = "";
        row.style.transformOrigin = "";
      }
      pinchBoxes.current.clear();

      const scrollerRect = scroller?.getBoundingClientRect();
      const focusClientX = (scrollerRect?.left ?? 0) + focusX;
      const focusClientY = (scrollerRect?.top ?? 0) + focusY;
      const elementAtPoint = scrollerRect ? document.elementFromPoint(focusClientX, focusClientY) : null;
      const page = (elementAtPoint?.closest(".pdf-reader-page-row") as HTMLElement | null) ?? (scroller
        ? ([...scroller.querySelectorAll<HTMLElement>(".pdf-reader-page-row")].find(
            (r) => {
              const rect = r.getBoundingClientRect();
              return rect.bottom > focusClientY && rect.top <= focusClientY;
            },
          ) ?? [...scroller.querySelectorAll<HTMLElement>(".pdf-reader-page-row")].find(
            (r) => r.getBoundingClientRect().bottom > (scrollerRect?.top ?? 0),
          ) ?? null)
        : null);
      const before_ = page?.getBoundingClientRect();
      const withinPageX = before_ ? focusClientX - before_.left : 0;
      const withinPageY = before_ ? focusClientY - before_.top : 0;

      resizePagesFor(before * applied);
      applyZoomPreviewDom(null);
      viewport.zoomBy(factor);

      if (!scroller || !page || !before_) return;
      const now = page.getBoundingClientRect();
      // Where that same point sits on screen now, and the scroll that puts it
      // back where the hand left it.
      const landedX = now.left + withinPageX * applied;
      const landedY = now.top + withinPageY * applied;
      scroller.scrollLeft += landedX - focusClientX;
      scroller.scrollTop += landedY - focusClientY;
    },
    [viewport, containerRef, resizePagesFor, suppressPageScrollRef, applyZoomPreviewDom],
  );

  /** Two fingers pan and pinch, whatever the tool — and one finger pans too,
   * because on a paper the stylus draws and the hand moves the page. Asked first
   * on every pointer event, and it takes the first finger's work away when the
   * second lands. */
  const gestures = useReaderGestures({
    scrollRef: containerRef,
    onGestureStart: cancelStroke,
    onZoomPreview: (factor, x, y) => applyZoomPreviewDom({ factor, x, y }),
    onZoomCommit: (factor, x, y) => commitZoom(factor, x, y),
  });

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const commitZoomRef = useRef(commitZoom);
  commitZoomRef.current = commitZoom;
  const cancelStrokeRef = useRef(cancelStroke);
  cancelStrokeRef.current = cancelStroke;
  const applyZoomPreviewDomRef = useRef(applyZoomPreviewDom);
  applyZoomPreviewDomRef.current = applyZoomPreviewDom;

  /** The mounted scroll container, as state, so the pinch effect below re-runs when it
   * mounts again (the error screen cleared) instead of keeping a listener-less div. */
  const [scrollerEl, setScrollerEl] = useState<HTMLDivElement | null>(null);
  const setScrollerRef = useCallback(
    (el: HTMLDivElement | null) => {
      containerRef.current = el;
      setScrollerEl(el);
    },
    [containerRef],
  );

  /**
   * Trackpad pinch (WheelEvent with ctrlKey) or Ctrl/Cmd+wheel: CSS-transform preview per frame, then
   * commitZoom after a 140ms pause.
   */
  useEffect(() => {
    const scroller = scrollerEl;
    if (!scroller) return;

    let commitTimer: number | null = null;
    let rafId: number | null = null;
    let accumulatedFactor = 1;
    let gestureFocus = { x: 0, y: 0 };
    let isPinching = false;
    let baseScale = 1;

    /** Draw the live zoom preview at most once a frame. */
    const showPreview = () => {
      if (rafId != null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        applyZoomPreviewDomRef.current({ factor: accumulatedFactor, x: gestureFocus.x, y: gestureFocus.y });
      });
    };

    const finishPinch = () => {
      if (commitTimer != null) {
        window.clearTimeout(commitTimer);
        commitTimer = null;
      }
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!isPinching) return;
      isPinching = false;
      const finalFactor = accumulatedFactor;
      accumulatedFactor = 1;
      commitZoomRef.current(finalFactor, gestureFocus.x, gestureFocus.y);
    };

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();

      const rect = scroller.getBoundingClientRect();
      if (!isPinching) {
        cancelStrokeRef.current();
        isPinching = true;
        accumulatedFactor = 1;
        baseScale = viewportRef.current.renderScale;
        gestureFocus = {
          x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
          y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
        };
      }

      let dy = event.deltaY;
      if (event.deltaMode === 1) dy *= 24;
      else if (event.deltaMode === 2) dy *= 100;
      dy = Math.max(-200, Math.min(200, dy));

      // Negative dy zooms in (> 1), positive dy zooms out (< 1)
      const factorDelta = Math.exp(-dy * 0.002);
      accumulatedFactor = readyCore().clampZoomFactor(accumulatedFactor * factorDelta, baseScale);

      showPreview();

      if (commitTimer != null) {
        window.clearTimeout(commitTimer);
      }
      commitTimer = window.setTimeout(finishPinch, 140);
    };

    const onGestureStart = (e: Event) => {
      e.preventDefault();
      cancelStrokeRef.current();
      const ge = e as unknown as { clientX?: number; clientY?: number };
      const rect = scroller.getBoundingClientRect();
      isPinching = true;
      accumulatedFactor = 1;
      baseScale = viewportRef.current.renderScale;
      gestureFocus = {
        x: Math.max(0, Math.min(rect.width, (ge.clientX ?? rect.left + rect.width / 2) - rect.left)),
        y: Math.max(0, Math.min(rect.height, (ge.clientY ?? rect.top + rect.height / 2) - rect.top)),
      };
    };

    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as unknown as { scale?: number };
      if (!isPinching) return;
      const scaleVal = typeof ge.scale === "number" ? ge.scale : 1;
      accumulatedFactor = readyCore().clampZoomFactor(scaleVal, baseScale);
      showPreview();
    };

    const onGestureEnd = (e: Event) => {
      e.preventDefault();
      finishPinch();
    };

    scroller.addEventListener("wheel", onWheel, { passive: false });
    scroller.addEventListener("gesturestart", onGestureStart, { passive: false });
    scroller.addEventListener("gesturechange", onGestureChange, { passive: false });
    scroller.addEventListener("gestureend", onGestureEnd, { passive: false });

    return () => {
      if (commitTimer != null) window.clearTimeout(commitTimer);
      if (rafId != null) cancelAnimationFrame(rafId);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("gesturestart", onGestureStart);
      scroller.removeEventListener("gesturechange", onGestureChange);
      scroller.removeEventListener("gestureend", onGestureEnd);
    };
  }, [scrollerEl]);

  const unpaintedPageSize = (size: ReaderPageSize, at: number, turn: number) => {
    const { width, height } = pageRenderSize(size, at, turn);
    return { width: `${width}px`, height: `${height}px`, minWidth: `${width}px`, minHeight: `${height}px` };
  };

  const onFigureTarget = useCallback((target: FigureTarget) => {
    setCaptionTarget(target);
    setFlashPage(target.page);
    const host = containerRef.current?.querySelector<HTMLDivElement>(`[data-page="${target.page}"]`);
    if (host && containerRef.current) {
      if (typeof target.y === "number") {
        const pageHeight = pageGeometries.current.get(target.page)?.pageHeight ?? pageSize?.height ?? 792;
        const screenY = (pageHeight - target.y) * scale;
        const container = containerRef.current;
        container.scrollTo({
          top: host.offsetTop + screenY - container.clientHeight / 3,
          behavior: "smooth",
        });
      } else {
        scrollWithin(containerRef.current, host, "center");
      }
    }
    window.setTimeout(() => {
      setCaptionTarget((cur) => (cur === target ? null : cur));
      setFlashPage((p) => (p === target.page ? null : p));
    }, 2200);
  }, [scale, pageSize, containerRef, pageGeometries]);
  const refs = useReaderReferences({
    pageItems,
    pageLinks,
    outline,
    contentHash,
    paperId,
    setPage: viewport.setPage,
    onFigureTarget,
  });
  // Once extraction, link measurement, and document analysis have all settled
  // for the current inputs, empty the retained all-page TextItemGeometry[]
  // arrays. Visible overlays read items on demand from `pageGeometries` / the
  // 8-page PDFium text-content LRU cache instead of retaining 40-100+ MB.
  const lastAnalysisInputsRef = useRef({ pageItems, pageLinks, outline });
  useEffect(() => {
    const prev = lastAnalysisInputsRef.current;
    const inputsChanged =
      prev.pageItems !== pageItems ||
      prev.pageLinks !== pageLinks ||
      prev.outline !== outline;
    lastAnalysisInputsRef.current = { pageItems, pageLinks, outline };
    if (inputsChanged || !extractionDone || !linksMeasured || refs.isAnalyzing) return;
    releasePageItems();
  }, [
    pageItems,
    pageLinks,
    outline,
    extractionDone,
    linksMeasured,
    refs.isAnalyzing,
    refs.analysisProgress,
    refs.index,
    releasePageItems,
  ]);
  // The two callbacks are stable; `refs` itself is a new object every render.
  const { startPrefetch, stopPrefetch } = refs;
  useEffect(() => {
    if (!sideCollapsed && activeSideTab === "references") {
      startPrefetch();
    } else {
      stopPrefetch();
    }
  }, [sideCollapsed, activeSideTab, startPrefetch, stopPrefetch]);

  const printAnnotationsOn = useCallback(
    (pageNumber: number) => annotationsByPage.get(pageNumber) ?? EMPTY_ANNOTATIONS,
    [annotationsByPage],
  );
  const readerPrint = useReaderPrint({
    pdf,
    numPages,
    rotation,
    contentHash,
    title: paperTitle,
    annotationsOn: printAnnotationsOn,
    fetchPicture,
  });

  const matchOnPage = useCallback(
    async (pageNumber: number): Promise<AnchorConfidence | null> => {
      if (!pdf || !locus) return null;
      const pageText = buildPageText(await pageTextItemsFor(pageNumber));
      const anchor = readyCore().resolveTextAnchor(pageText.text, pageScopedLocus(locus));
      return anchor?.confidence ?? null;
    },
    [pdf, locus, pageTextItemsFor],
  );

  const highlightOnPage = useCallback(
    async (pageNumber: number): Promise<void> => {
      if (!pdf || !locus) return;
      const pageVp = pageViewport(pdf.pageBox(pageNumber - 1).view, { scale, rotation });
      const items = await pageTextItemsFor(pageNumber);
      const pageText = buildPageText(items);
      const anchor = readyCore().resolveTextAnchor(pageText.text, pageScopedLocus(locus));
      if (!anchor) return;

      const host = containerRef.current?.querySelector<HTMLDivElement>(
        `[data-page="${pageNumber}"]`,
      );
      if (!host) return;

      for (const range of pageText.items) {
        if (range.end <= anchor.start || range.start >= anchor.end) continue;
        const item = items[range.index]!;
        const tx = multiplyTransform(pageVp.transform, item.transform);
        const fontHeight = Math.hypot(tx[2]!, tx[3]!) || item.height * scale;
        const width = (item.width || 0) * scale;
        const left = tx[4]!;
        const top = tx[5]! - fontHeight;
        const hl = document.createElement("div");
        hl.className = "pdf-reader-hl";
        hl.style.left = `${left}px`;
        hl.style.top = `${top}px`;
        hl.style.width = `${Math.max(width, 2)}px`;
        hl.style.height = `${Math.max(fontHeight, 2)}px`;
        host.appendChild(hl);
      }
    },
    [pdf, locus, scale, rotation, containerRef, pageTextItemsFor],
  );

  // The pages on screen, for the pen (`pdfPenPages`) and text-layer overlays (`pdfOverlayPages`).
  const [visibleRatios, setVisibleRatios] = useState<ReadonlyMap<number, number>>(() => new Map());
  const penPages = useMemo(
    () => pdfPenPages(visibleRatios, viewport.page, numPages),
    [visibleRatios, viewport.page, numPages],
  );
  const overlayPages = useMemo(
    () => pdfOverlayPages(penPages, viewport.page, numPages),
    [penPages, viewport.page, numPages],
  );
  const findMatchedPages = useMemo(
    () => new Set(find.matches.map((m) => m.pageIndex + 1)),
    [find.matches],
  );
  const findMarks = useMemo(() => {
    if (!find.matches.length) return [];
    const loadedItems = new Map<number, TextItemGeometry[]>();
    for (const { pageIndex } of find.matches) {
      const pageNum = pageIndex + 1;
      if (loadedItems.has(pageNum)) continue;
      const geo = pageGeometries.current.get(pageNum);
      if (geo && geo.items.length > 0) {
        loadedItems.set(pageNum, geo.items as TextItemGeometry[]);
      } else {
        const retained = pageItems.get(pageNum);
        if (retained && retained.length > 0) loadedItems.set(pageNum, retained);
      }
    }
    return readyCore().findMarks(
      find.matches,
      numPages,
      findMarkPages(
        find.matches,
        loadedItems,
        (p) => pageGeometries.current.get(p)?.pageHeight ?? pageSize?.height ?? 0,
      ),
    );
  }, [find.matches, numPages, pageItems, pageGeometries, pageSize]);
  const overlayPageItems = (pageNumber: number): readonly TextItemGeometry[] | undefined => {
    const geo = pageGeometries.current.get(pageNumber);
    if (geo && geo.items.length > 0) return geo.items;
    const retained = pageItems.get(pageNumber);
    if (retained && retained.length > 0) return retained;
    if (!pdf) return undefined;
    try {
      return pageTextItems(pdf, pageNumber);
    } catch {
      return undefined;
    }
  };
  // Mount at most ONE <PdfInkPen> worker (9.2 MB WASM + OffscreenCanvas) on demand
  // when the pointer enters or presses a page, and release it after 20 s idle or hide.
  const [activePenPage, setActivePenPage] = useState<number | null>(null);
  const penIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabShown = usePaneTabShown();
  const released = !(screenActive && tabShown);
  const penToolActive = pdfPenMounts(canCreate, Boolean(pageSize), createTool);
  const touchPenPage = useCallback((pageNum: number) => {
    setActivePenPage((prev) => (prev === pageNum ? prev : pageNum));
    if (penIdleRef.current) clearTimeout(penIdleRef.current);
    penIdleRef.current = setTimeout(() => {
      penIdleRef.current = null;
      setActivePenPage(null);
    }, 20_000);
  }, []);
  useEffect(() => {
    if (!penToolActive || released) {
      if (penIdleRef.current) {
        clearTimeout(penIdleRef.current);
        penIdleRef.current = null;
      }
      setActivePenPage(null);
    }
    return () => {
      if (penIdleRef.current) {
        clearTimeout(penIdleRef.current);
        penIdleRef.current = null;
      }
    };
  }, [penToolActive, released]);
  // The pages the tracker set, not yet rendered: they follow the scroll, so the
  // page effect must not scroll to them.
  const trackedPages = useRef<number[]>([]);
  // The page the reader's own smooth jump is heading to, until it is in view or the scroll stops.
  const jumping = useRef<number | null>(null);
  const onVisibleChange = useCallback(
    (ratios: ReadonlyMap<number, number>) => {
      // Only which pages show matters to the pen; a ratio crossing a threshold
      // must not re-render every page row.
      setVisibleRatios((prev) => (sameOnScreen(prev, ratios) ? prev : new Map(ratios)));
      let bestPage = 0;
      let bestRatio = 0;
      for (const [n, ratio] of ratios) {
        if (ratio > bestRatio) {
          bestRatio = ratio;
          bestPage = n;
        }
      }
      if (bestPage > 0 && bestRatio >= 0.35) {
        if (!trackerFollows(jumping.current, bestPage)) return;
        jumping.current = null;
        if (bestPage === viewport.page) return;
        trackedPages.current = [...trackedPages.current, bestPage];
        viewport.setPage(bestPage);
      }
    },
    [viewport],
  );

  usePdfPageWindow({
    rootRef: containerRef,
    pdf,
    numPages,
    released,
    renderPage,
    evictPage,
    evictCanvas,
    onVisibleChange,
  });

  // Scroll when the toolbar / keyboard changes the current page.
  const pageScrolled = useRef<PageScrolled | null>(null);
  useEffect(() => {
    if (!pdf || numPages === 0) return;
    const step = pageScrollStep(pageScrolled.current, pdf, viewport.page, trackedPages.current, suppressPageScrollRef.current);
    pageScrolled.current = { doc: pdf, page: viewport.page };
    trackedPages.current = step.tracked;
    if (step.clearHeld) suppressPageScrollRef.current = false;
    const host = step.scrollTo === null ? null : containerRef.current?.querySelector<HTMLElement>(
      `[data-page="${step.scrollTo}"]`,
    );
    if (host) jumping.current = step.scrollTo;
    if (host && containerRef.current) scrollWithin(containerRef.current, host, "start");
    // A reader behind another tab reopens its document too; it paints on return.
    if (!released) void renderPage(viewport.page);
  }, [viewport.page, pdf, numPages, renderPage, containerRef, suppressPageScrollRef, released]);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // A jump that needed no scroll gets no scrollend: the reader's own hand on the page ends it too.
    const end = () => { jumping.current = null; };
    const events = ["scrollend", "wheel", "touchstart", "pointerdown"] as const;
    for (const e of events) el.addEventListener(e, end, { passive: true });
    return () => { for (const e of events) el.removeEventListener(e, end); };
  }, [containerRef, pdf]);

  useEffect(() => {
    // Read the ref, not the prop: a hidden reader unmounts its pdf, and a reopen
    // must still find a cited locus that has not been reached yet.
    const target = pendingLocusRef.current;
    if (!pdf || !target) {
      clearHighlights();
      // A reopen of a locus already reached: repaint its highlight in place and
      // leave the scroll to the reading-place restore.
      const applied = appliedMatch.current;
      if (pdf && locus && applied?.locus === locus) {
        let cancelled = false;
        void (async () => {
          await renderPage(applied.pageNumber);
          if (!cancelled) await highlightOnPage(applied.pageNumber);
          if (!cancelled) {
            setJump({
              status: applied.confidence === "high" ? "found" : "low",
              pageNumber: applied.pageNumber,
              confidence: applied.confidence,
            });
          }
        })();
        return () => {
          cancelled = true;
          clearHighlights();
        };
      }
      setJump({ status: "idle" });
      return;
    }
    let cancelled = false;
    clearHighlights();
    setJump({ status: "searching" });
    void (async () => {
      let firstMatch: { pageNumber: number; confidence: AnchorConfidence } | null = null;
      try {
        const order: number[] = [];
        const hinted = typeof page === "number" ? page + 1 : undefined;
        const hintedOk = hinted != null && hinted >= 1 && hinted <= pdf.pageCount();
        if (hintedOk) order.push(hinted!);
        for (let n = 1, count = pdf.pageCount(); n <= count; n++) if (n !== hinted) order.push(n);

        let extraMatches = 0;
        let painted = false;

        const paintMatch = async (
          match: { pageNumber: number; confidence: AnchorConfidence },
          confidence: AnchorConfidence,
        ) => {
          await renderPage(match.pageNumber);
          if (cancelled) return;
          clearHighlights();
          await highlightOnPage(match.pageNumber);
          if (cancelled) {
            clearHighlights();
            return;
          }
          const host = containerRef.current?.querySelector<HTMLElement>(
            `[data-page="${match.pageNumber}"]`,
          );
          if (host && containerRef.current) scrollWithin(containerRef.current, host, "center");
          viewport.setPage(match.pageNumber);
          pendingLocusRef.current = undefined;
          appliedMatch.current = { locus: target, pageNumber: match.pageNumber, confidence };
          setJump({
            status: confidence === "high" ? "found" : "low",
            pageNumber: match.pageNumber,
            confidence,
          });
        };

        for (const pageNumber of order) {
          if (cancelled) return;
          let confidence: AnchorConfidence | null = null;
          try {
            confidence = await matchOnPage(pageNumber);
          } catch {
            continue;
          }
          if (!confidence) continue;
          if (!firstMatch) {
            firstMatch = { pageNumber, confidence };
            await paintMatch(firstMatch, confidence);
            painted = true;
            continue;
          }
          extraMatches += 1;
          break;
        }

        if (cancelled) return;
        if (!firstMatch) {
          pendingLocusRef.current = undefined;
          setJump({ status: "missed" });
          return;
        }

        const finalConfidence: AnchorConfidence =
          extraMatches > 0 || firstMatch.confidence === "low" ? "low" : firstMatch.confidence;

        if (!painted || finalConfidence !== firstMatch.confidence || extraMatches > 0) {
          await paintMatch(firstMatch, finalConfidence);
        }
      } catch {
        if (!cancelled && !firstMatch) {
          pendingLocusRef.current = undefined;
          setJump({ status: "missed" });
        }
      }
    })();
    return () => {
      cancelled = true;
      clearHighlights();
    };
    // viewport.setPage is stable enough; omit viewport object to avoid re-jumps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, locus, page, matchOnPage, highlightOnPage, renderPage, clearHighlights]);

  /** Where the last press on the page began, so a tap off the create bar dismisses it. */
  const pressRef = useRef<PagePress | null>(null);

  /**
   * The end of a selection raises the create popover; a press inside the popover is not a new selection.
   */
  function onSelectionEnd(event: React.PointerEvent) {
    if (!canCreate || createTool !== "select") return;
    if ((event.target as Element).closest?.(".pdf-reader-create-bar")) return;
    const down = pressRef.current;
    pressRef.current = null;
    if (readyCore().isDismissTap(down, { x: event.clientX, y: event.clientY, time: event.timeStamp }, pendingCreate !== null)) {
      window.getSelection()?.removeAllRanges();
      setPendingCreate(null);
      return;
    }
    // A drag that moved an ink mark is not a text selection.
    if (isMovingInk()) return;
    const root = containerRef.current;
    if (!root) return;
    const sel = window.getSelection();
    const span = pageSpanFromSelection(sel, root);
    if (!span) {
      setPendingCreate(null);
      return;
    }
    const { startPage } = span;
    const isCrossPage = span.endPage === startPage + 1;
    const endPage = isCrossPage ? span.endPage : startPage;

    const layer = root.querySelector(`[data-page="${startPage}"] .pdf-reader-textlayer`);
    if (!layer) {
      setPendingCreate(null);
      return;
    }
    const geometry = pageGeometries.current.get(startPage);
    if (!geometry || geometry.items.length === 0) {
      setPendingCreate(null);
      return;
    }

    let range: TextSelectionRange | null = null;
    if (!isCrossPage) {
      range = selectionRangeFromDom(sel, layer);
    } else {
      const startOff = startOffsetInTextLayer(sel, layer);
      if (startOff) {
        const lastIdx = geometry.items.length - 1;
        const lastOff = geometry.items[lastIdx]!.str.length;
        range = readyCore().textSelectionFromOffsets(startOff, { itemIndex: lastIdx, offset: lastOff });
      }
    }
    if (!range) {
      setPendingCreate(null);
      return;
    }

    // Capture exact PDF user-space rects from active DOM selection text nodes only
    // (never wrapper containers or the writing margin on cross-page drags).
    const exactRects: number[][] = [];
    const nextPageRects: number[][] = [];
    const selectedBoxes: ClientBox[] = [];
    const domRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    if (domRange) {
      const startPageEl = root.querySelector<HTMLElement>(`[data-page="${startPage}"] .pdf-reader-page`);
      const endPageEl = isCrossPage
        ? root.querySelector<HTMLElement>(`[data-page="${endPage}"] .pdf-reader-page`)
        : null;
      const endLayer = isCrossPage
        ? root.querySelector(`[data-page="${endPage}"] .pdf-reader-textlayer`)
        : null;

      if (startPageEl) {
        const startBox = startPageEl.getBoundingClientRect();
        const pStart = pageProjection(startPage);
        for (const cr of collectPageSelectionRects(domRange, layer, startBox)) {
          selectedBoxes.push(cr);
          const left = cr.left - startBox.left;
          const top = cr.top - startBox.top;
          const p1 = readyCore().screenPointToPdf(left, top, pStart);
          const p2 = readyCore().screenPointToPdf(left + cr.width, top + cr.height, pStart);
          exactRects.push([
            Math.min(p1.x, p2.x),
            Math.min(p1.y, p2.y),
            Math.max(p1.x, p2.x),
            Math.max(p1.y, p2.y),
          ]);
        }
      }

      if (isCrossPage && endPageEl && endLayer) {
        const endBox = endPageEl.getBoundingClientRect();
        const pEnd = pageProjection(endPage);
        for (const cr of collectPageSelectionRects(domRange, endLayer, endBox)) {
          selectedBoxes.push(cr);
          const left = cr.left - endBox.left;
          const top = cr.top - endBox.top;
          const p1 = readyCore().screenPointToPdf(left, top, pEnd);
          const p2 = readyCore().screenPointToPdf(left + cr.width, top + cr.height, pEnd);
          nextPageRects.push([
            Math.min(p1.x, p2.x),
            Math.min(p1.y, p2.y),
            Math.max(p1.x, p2.x),
            Math.max(p1.y, p2.y),
          ]);
        }
      }
    }

    const fullText = sel?.toString().trim() || "";
    const draft = draftFromTextSelection({
      type: "highlight",
      color: highlightHex,
      selection: range,
      page: { ...geometry, items: [...geometry.items] },
      exactRects: exactRects.length > 0 ? exactRects : undefined,
      nextPageRects: nextPageRects.length > 0 ? nextPageRects : undefined,
      fullText: fullText || undefined,
    });
    if (!draft) {
      setPendingCreate(null);
      return;
    }

    let at: SelectionAnchor | null = null;
    if (domRange) {
      if (isCrossPage && selectedBoxes.length > 0) {
        let bestRect = selectedBoxes[selectedBoxes.length - 1]!;
        let bestDist = Math.abs(bestRect.top + bestRect.height / 2 - event.clientY);
        for (let i = 0; i < selectedBoxes.length; i++) {
          const cr = selectedBoxes[i]!;
          const dist = Math.abs(cr.top + cr.height / 2 - event.clientY);
          if (dist < bestDist) {
            bestDist = dist;
            bestRect = cr;
          }
        }
        at = boxAnchor(bestRect as DOMRect, root);
      } else {
        at = selectionAnchor(domRange, root);
      }
    }
    if (!at) {
      setPendingCreate(null);
      return;
    }

    setPendingCreate({
      pageNumber: startPage,
      quote: fullText || draft.text || "",
      selection: range,
      exactRects: exactRects.length > 0 ? exactRects : undefined,
      nextPageRects: nextPageRects.length > 0 ? nextPageRects : undefined,
      at,
    });
  }

  async function createFromPending(
    type: Extract<ReaderAnnotationType, "highlight" | "underline">,
    color: string,
    comment = "",
  ) {
    if (!pendingCreate) return;
    const geometry = pageGeometries.current.get(pendingCreate.pageNumber);
    if (!geometry) return;
    const draft = draftFromTextSelection({
      type,
      color,
      selection: pendingCreate.selection,
      page: { ...geometry, items: [...geometry.items] },
      exactRects: pendingCreate.exactRects,
      nextPageRects: pendingCreate.nextPageRects,
      fullText: pendingCreate.quote,
      comment,
    });
    if (!draft) return;
    await persistDraft(draft);
  }

  /** Lay a picked picture in the middle of the page in view, over the page (the Insert menu). */
  async function addPicture(file: File) {
    if (!paperId || !file.type.startsWith("image/")) return;
    const pageNumber = viewport.page;
    const geometry = pageGeometries.current.get(pageNumber);
    const pageWidth = geometry?.pageWidth ?? pageSize?.width;
    const pageHeight = geometry?.pageHeight ?? pageSize?.height;
    if (!pageWidth || !pageHeight) return;
    let aspect = 4 / 3;
    try {
      const bitmap = await createImageBitmap(file);
      aspect = bitmap.width / bitmap.height;
      bitmap.close();
    } catch {
      // Unreadable here but maybe not to the <img>: keep the default shape.
    }
    const ext = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") || "png";
    // The upload is the step that fails (no network, a server without storage),
    // and it used to fail silently: the menu closed and no picture came.
    let path: string;
    try {
      path = await getContainer().papers.uploadImage(paperId, file, ext);
    } catch (err) {
      setAnnError(`The picture could not be uploaded: ${errorMessage(err)}`);
      return;
    }
    await persistDraft(draftPicture({ path, pageIndex: pageNumber - 1, pageWidth, pageHeight, aspect }));
  }

  const onPickPicture = useCallback((file: File) => {
    void addPictureRef.current(file);
  }, []);

  if (error) {
    return (
      <div className="pdf-reader-error card">
        <p>{error}</p>
        {openUrl && <SafeExternalLink href={openUrl}>Open the original PDF</SafeExternalLink>}
      </div>
    );
  }

  // The sidebar's tabs (mock B: Notes, then Outline); both tab strips
  // (narrow toolbar, wide sidebar) show these. References opens from a link
  // under the outline. A paper with no notes and no way to add one falls back to Outline.
  const hasNotes = listed.length > 0 || canCreate;
  const sideTab = activeSideTab === "annotations" && !hasNotes ? "outline" : activeSideTab;
  const referencesLabel = refs.index.references.length
    ? `References (${refs.index.references.length})`
    : textAnnotationsCount > 0
    ? `References (${textAnnotationsCount})`
    : "References";
  const sideTabs = [
    ...(hasNotes ? [{ value: "annotations" as const, label: "Notes", title: "Notes & highlights" }] : []),
    { value: "outline" as const, label: "Outline", title: "Table of contents / outline" },
  ];

  return (
    <div
      className={`pdf-reader${focus ? " is-focus" : ""}`}
      ref={rootRef}
      tabIndex={0}
      role="region"
      aria-label="PDF reader"
      onPointerDownCapture={(event) => {
        if (rootRef.current) pointerFocusTarget(event.target as Element, rootRef.current)?.focus({ preventScroll: true });
      }}
      style={
        {
          // Tint the live text selection with the colour the highlight will
          // actually be, so dragging over text previews the result instead of
          // showing the browser's default blue until you confirm.
          ["--reader-select-color" as string]: highlightHex,
        } as CSSProperties
      }
    >
      {focus && (
        <span className="focus-exit">
          <IconButton label="Exit focus" tip={`Exit focus (${readyCore().shortcutLabel("F11", isMacPlatform())})`} size="sm" onClick={toggleFocus}>
            <FocusGlyph on />
          </IconButton>
        </span>
      )}
      {locus && jump.status !== "idle" && (
        <div className={`pdf-reader-banner pdf-reader-banner--${jump.status}`} role="status">
          {jump.status === "searching" && "Locating the cited passage…"}
          {jump.status === "found" && `Jumped to the cited passage (page ${jump.pageNumber}).`}
          {jump.status === "low" &&
            `Best match on page ${jump.pageNumber} — the source may have changed, so verify the highlight.`}
          {jump.status === "missed" && (
            <>
              Could not locate the exact passage.{" "}
              {openUrl && <SafeExternalLink href={openUrl}>Open the original PDF</SafeExternalLink>}
              .
            </>
          )}
        </div>
      )}
      {/* One panel, two rows: viewport controls above, find/view/annotate below.
          Two free-floating wrapping bars read as scattered chrome. */}
      {/* In the Editor the bar goes up to the one toolbar; in the reader's own
          focus it stays, so the pen palette can float over the page. */}
      <ToolbarSlot inline={focus}>
      <div className="pdf-reader-chrome" ref={chromeRef} data-phone-panel={phonePanel}>
        <div className="pdf-reader-tools">
          {/* Wide screens switch tabs in the expanded sidebar. */}
          <div className={`pdf-reader-group pdf-reader-more${toolbarExtra ? "" : " pdf-reader-narrow-only"}`}>
            {!viewOnly && (
              <ViewSwitch
                label="Sidebar view"
                className="pdf-reader-side-seg pdf-reader-narrow-only"
                value={sideCollapsed ? null : sideTab}
                onChange={selectSideTab}
                options={sideTabs}
              />
            )}
            {toolbarExtra}
          </div>
          <span className="pdf-reader-focus-btn">
            <IconButton size="sm" label="Focus" tip={`Focus (${readyCore().shortcutLabel("F11", isMacPlatform())})`} onClick={toggleFocus}>
              <FocusGlyph on={false} />
            </IconButton>
          </span>
        </div>
        {/* The ink note's own bar, not a copy of it: same tools, same swatches,
            same nibs, same fold and move handles. Select and the Insert tools
            put the pen away; any ink tool takes it out. A paper the reader may
            not mark greys its tools and keeps pages, view, find and more. */}
        <InkBar
          readOnly={!canCreate}
          viewOnly={viewOnly}
          tool={barToolFor(pen.prefs.tool)}
          colour={drawColour}
          palette={inkPalette}
          width={inkWidth}
          highlighterWidth={markerWidth}
          canUndo={inkUndo.canUndo}
          canRedo={inkUndo.canRedo}
          page={viewport.page}
          pages={Math.max(1, numPages)}
          onPrevPage={() => viewport.setPage(viewport.page - 1)}
          onNextPage={() => viewport.setPage(viewport.page + 1)}
          onGoToPage={viewport.setPage}
          view={{
            zoomPercent: Math.round(viewport.renderScale * 100),
            onZoomIn: viewport.zoomIn,
            onZoomOut: viewport.zoomOut,
            onZoomTo: (percent) => viewport.setCustomScale(percent / 100),
            fit: viewport.fit,
            onFitPage: penOpen ? undefined : viewport.fitPage,
            onFitWidth: penOpen ? undefined : viewport.fitWidth,
            onRotate: viewport.rotateClockwise,
            writingPage,
            onWritingPage: viewOnly ? undefined : toggleWritingPage,
          }}
          find={
            <ReaderSearchBar
              pages={pageTexts}
              isOpen={searchOpen}
              onOpenChange={setSearchOpen}
              onJump={(match) => {
                viewport.setPage(match.pageIndex + 1);
              }}
              onMatches={(matches, active) => setFind({ matches, active })}
            />
          }
          onPrintPaper={(withComments) => void readerPrint.print(withComments)}
          selectActive={!penOpen && pickedTool === "select"}
          onSelect={() => putPenAway("select")}
          insertTool={penOpen ? null : pickedTool === "image" ? "clip" : pickedTool === "text" ? "text" : null}
          onClip={canCreate ? () => putPenAway("image") : undefined}
          onTextBox={canCreate ? () => putPenAway("text") : undefined}
          quickColours={quickColours}
          onQuickColour={setQuickColour}
          onTool={(tool) => {
            // Switching tool ends the mark in progress, so the next stroke
            // never merges into one drawn with a different nib.
            endInkGroup();
            if (!penOpen) {
              setPenOpen(true);
              syncPenParam(true);
            }
            pen.setTool(readerToolFor(tool));
          }}
          onColour={(colour) => {
            endInkGroup();
            setToolColour(colourTool, colour);
          }}
          onWidth={(width) => {
            endInkGroup();
            pen.setWidth(width);
            setWidthForColour("pen", width);
          }}
          onHighlighterWidth={(width) => {
            endInkGroup();
            pen.setHighlighterWidth(width);
            setWidthForColour("highlighter", width);
          }}
          onUndo={() => void inkUndo.undo()}
          onRedo={() => void inkUndo.redo()}
          onAddPicture={canCreate ? () => pictureInput.current?.click() : undefined}
        />
        {readerPrint.printDoc ? (
          <InkPrintPreview
            html={readerPrint.printDoc.html}
            title={readerPrint.printDoc.title}
            onClose={readerPrint.closePrint}
          />
        ) : null}
        {canCreate && (
          <HiddenPictureInput inputRef={pictureInput} onPick={onPickPicture} />
        )}
      </div>
      </ToolbarSlot>
      {/* Both rectangle tools look identical while dragging, so say which one
          is armed and what releasing will do. The pointer tool says more with
          the pen out than without it: with the pen away the ink is read-only,
          so it highlights text and nothing else. */}
      {/* Phone only (PhoneReader mock): the colour, ink and annotation list sit
          in one pill above the tab bar, in thumb reach. The wide toolbar's own
          copies of these hide at the same width. */}
      {canCreate && (
        <div className="pdf-reader-pill" role="toolbar" aria-label="Annotate" {...roving}>
          {!penOpen && (
            <div className="pdf-reader-pill-colours" role="group" aria-label="Annotation colour">
              {quickColours.slice(0, 4).map((colour, i) => (
                <Swatch
                  // By slot: two slots may hold one colour, and a shared key drops one.
                  key={i}
                  label={`Colour ${colour}`}
                  colour={quickHexes[i]}
                  selected={drawColour === colour}
                  onClick={() => {
                    endInkGroup();
                    setToolColour(colourTool, colour);
                  }}
                />
              ))}
            </div>
          )}
          {!penOpen && <span className="pdf-reader-pill-sep" aria-hidden="true" />}
          <ToolButton
            pressed={penOpen}
            label="Ink mode"
            onClick={() => {
              endInkGroup();
              const next = !penOpen;
              setPenOpen(next);
              syncPenParam(next);
            }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20h4L19 9l-4-4L4 16z" />
            </svg>
          </ToolButton>
          {!penOpen && (
            <ToolButton
              pressed={!sideCollapsed && sideTab === "annotations"}
              label={`Notes${listed.length ? ` (${listed.length})` : ""}`}
              tip="Notes"
              onClick={() => selectSideTab("annotations")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M5 6h14M5 12h14M5 18h9" />
              </svg>
            </ToolButton>
          )}
        </div>
      )}
      {annError && (
        <div className="pdf-reader-banner pdf-reader-banner--low" role="alert">
          {annError}{" "}
          <Button variant="ghost" size="sm" onClick={() => setAnnError(null)}>
            Dismiss
          </Button>
        </div>
      )}
      <div
        className={`pdf-reader-body${
          sidePanel
            ? sideCollapsed
              ? " pdf-reader-body--rail"
              : " pdf-reader-body--outline"
            : ""
        }`}
      >
        {/* The scrollbar ticks sit on a wrapper, not inside the scroller, so
            they stay put while the pages move. */}
        <div className="pdf-reader-scroll-wrap">
        <FindMarks marks={findMarks} active={find.active} />
        <div
          className="pdf-reader-scroll"
          ref={setScrollerRef}
          onPointerUp={onSelectionEnd}
          // A press anywhere else puts the mark popover away; its own presses stop short of here.
          onPointerDown={(e) => {
            setMarkAt(null);
            const inBar = (e.target as Element).closest?.(".pdf-reader-create-bar");
            pressRef.current = inBar ? null : { x: e.clientX, y: e.clientY, time: e.timeStamp };
          }}
        >
          {!pdf && <div className="pdf-reader-loading">Loading PDF…</div>}
          {/* In the scroller, so it scrolls with the words it is about. */}
          {pendingCreate && canCreate && (
            <SelectionCreateBar
              at={pendingCreate.at}
              busy={createBusy}
              highlightColour={highlightHex}
              underlineColour={underlineHex}
              onCreate={(type, color, comment) => {
                rememberToolColour(type, color, inkPalette);
                void createFromPending(type, color, comment);
              }}
              onCancel={() => setPendingCreate(null)}
              quote={pendingCreate.quote}
              paperTitle={paperTitle}
            />
          )}
          {!pendingCreate && canCreate && (!penOpen || markPopover?.ann.type === "text") && markPopover && (
            <MarkPopover
              at={markPopover.at}
              actions={markPopover.actions}
              colour={markPopover.ann.color}
              colours={markQuickHexes(markPopover.ann.type)}
              onColour={(colour) => {
                rememberRecolour(
                  markPopover.ann.type === "underline" ? "highlight" : markPopover.ann.type,
                  colour,
                  inkPalette,
                );
                void updateLocal(markPopover.ann.id, { color: colour });
              }}
              quote={markPopover.ann.text}
              paperTitle={paperTitle}
              onComment={(comment) => {
                setMarkAt(null);
                void updateLocal(markPopover.ann.id, { comment });
              }}
              onDelete={() => {
                setMarkAt(null);
                void removeLocal(markPopover.ann.id);
              }}
              onClose={() => setMarkAt(null)}
            />
          )}
          {Array.from({ length: numPages }, (_, i) => i + 1).map((n) => (
            // One row per page: the page plus the pen strip beside it. The row is the drawing surface, or strokes
            // starting in the strip were never captured; `screenToPdf` still measures the page box.
            <div
              className="pdf-reader-page-row"
              data-page={n}
              key={n}
              role="group"
              aria-label={`Page ${n} of ${numPages}`}
              // The tool's own pointer, from the one table both surfaces read
              // (`INK_TOOL_CURSORS`): a crosshair for a nib that is aimed, the
              // eraser's ring for the tip that rubs out. Set here rather than in
              // CSS because the page's class list cannot carry a data URL.
              style={canCreate && pageCursor ? { cursor: pageCursor } : undefined}
              onPointerEnter={(e) => {
                if (penToolActive && e.pointerType !== "touch") touchPenPage(n);
              }}
              // Two fingers first (a pinch must not also draw), then a placed picture (a mouse drags it).
              onPointerDown={(e) => {
                if (penToolActive && e.pointerType !== "touch") touchPenPage(n);
                if (gestures.begin(e)) return;
                if (pictures.pointerDown(n, e)) return;
                // A tap on a text box selects it; it does not start another box.
                if (createTool === "text" && (e.target as Element).closest(".pdf-reader-ann.is-text")) return;
                onPagePointerDown(n, e);
              }}
              onPointerMove={(e) => {
                if (gestures.move(e)) return;
                if (pictures.pointerMove(e)) return;
                onPagePointerMove(e);
              }}
              onPointerUp={(e) => {
                if (gestures.end(e)) return;
                if (pictures.pointerUp(e)) return;
                onPagePointerUp(n, e);
              }}
              onPointerCancel={(e) => {
                if (gestures.end(e)) return;
                if (pictures.pointerUp(e)) return;
                // A cancelled pointer never lifted: its stroke is dropped, not saved.
                onPagePointerCancel(e);
              }}
              onLostPointerCapture={onPagePointerCancel}
              onPointerLeave={onPagePointerLeave}
            >
              <div
                className={`pdf-reader-page${
                  readyCore().toolOwnsThePage(createTool) && canCreate ? " pdf-reader-page--draw" : ""
                }${createTool === "erase" && canCreate ? " pdf-reader-page--erase" : ""}${
                  penSeen ? " pdf-reader-page--pen" : ""
                }${flashPage === n ? " pdf-reader-flash" : ""}`}
                // Unpainted pages take the document's page size, so a jump to page N lands on page N.
                style={pageSize && !pageGeometries.current.has(n) ? unpaintedPageSize(pageSize, scale, rotation) : undefined}
              >
                {/* An img, not a canvas: a canvas is a GPU layer and lifts every
                    overlay above it into one too (page-bitmap.ts). No src until painted. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="pdf-reader-bitmap" alt="" draggable={false} />
                {pageSize && (
                  <AnnotationOverlay
                    annotations={pageAnnotations(n)}
                    contentHash={contentHash}
                    pageNumber={n}
                    scale={scale}
                    rotation={rotation}
                    pageHeight={pageGeometries.current.get(n)?.pageHeight ?? pageSize.height}
                    pageWidth={pageGeometries.current.get(n)?.pageWidth ?? pageSize.width}
                    selectedId={selectedAnnId}
                    // No lasso selection survives the pen being put down, and
                    // `undefined` is a stable prop where a fresh `[]` would
                    // re-render every page's overlay on every frame.
                    inkSelectedIds={inkEditable ? lassoed : undefined}
                    // What the lasso caught is deleted from a menu at it;
                    // Delete takes the whole selection, as one undo step.
                    inkSelectionActions={
                      inkEditable && lassoed.length > 0 ? (
                        <InkSelectionChip
                          count={lassoed.length}
                          onDelete={() => {
                            const doomed = [...lassoed];
                            clearLasso();
                            void removeMany(doomed);
                          }}
                        />
                      ) : undefined
                    }
                    onSelect={selectOnPage}
                    fetchPicture={fetchPicture}
                    pictureEdit={pictures.edit?.pageNumber === n ? pictures.edit : null}
                    onPictureChange={pictures.change}
                    onPictureReorder={pictures.reorder}
                    onPictureRemove={pictures.remove}
                    onPictureClose={pictures.close}
                    textEdit={textEdit?.page === n ? textEdit.edit : null}
                    onTextCommit={commitText}
                    onTextCancel={cancelText}
                    onEditText={editTextOnPage}
                  />
                )}
                {/* Inside the page, because it decorates the page's own text
                    layer rather than painting a sibling layer over it. Only
                    mounted for visible / near pages so large PDFs do not keep
                    hundreds of offscreen MutationObservers or text-item arrays. */}
                {(() => {
                  if (!pageSize || released || !overlayPages.has(n)) return null;
                  const hasMentions = refs.index.mentionsByPage.has(n);
                  const hasMatches = findMatchedPages.has(n);
                  if (!hasMentions && !hasMatches) return null;
                  const items = overlayPageItems(n);
                  if (!items || items.length === 0) return null;
                  return (
                    <>
                      {hasMentions && (
                        <CitationTextLayer
                          mentions={refs.index.mentionsByPage.get(n)!}
                          items={items}
                          onOpen={refs.openMention}
                          onPrefetch={refs.prefetchMention}
                          selectedKey={refs.open?.hit.key ?? null}
                        />
                      )}
                      {hasMatches && (
                        <FindOverlay
                          matches={find.matches}
                          active={find.active}
                          pageIndex={n - 1}
                          items={items}
                          projection={pageProjection(n)}
                        />
                      )}
                    </>
                  );
                })()}
                {captionTarget?.page === n && (
                  <TargetHighlightOverlay
                    target={captionTarget}
                    scale={scale}
                    pageHeight={pageGeometries.current.get(n)?.pageHeight ?? pageSize?.height ?? 792}
                    pageWidth={pageGeometries.current.get(n)?.pageWidth ?? pageSize?.width ?? 612}
                  />
                )}
              </div>
              {/* The notes' pen, over the row (page and margin strip), mounted lazily on
                  the single active hovered/drawn page so opening a PDF never spawns 3-5
                  simultaneous WASM ink workers. */}
              {pageSize && screenActive && tabShown && penToolActive && activePenPage === n && penPages.has(n) && (
                <PdfInkPen
                  pageNumber={n}
                  scale={scale}
                  projection={pageProjection(n)}
                  pageHeight={pageGeometries.current.get(n)?.pageHeight ?? pageSize.height}
                  tool={createTool === "highlighter" ? "highlighter" : "pen"}
                  width={inkWidth}
                  highlighterWidth={markerWidth}
                  colour={drawColour}
                  palette={inkPalette}
                  nibPoints={nibPoints}
                  persistInkStroke={persistInkStroke}
                  registerCancel={registerPenCancel}
                />
              )}
              {writingPage && pageSize && (
                <PageMargin
                  notes={layoutMarginNotes(pageAnnotations(n), pageProjection(n), MARGIN_PIN_HEIGHT)}
                  numbers={pinNumbers}
                  width={marginWidth(n)}
                  selectedId={selectedAnnId}
                  onSelect={selectAnnotation}
                />
              )}
              {pageSize && draftShape?.pageNumber === n && (
                <DraftShapeOverlay
                  shape={draftShape}
                  color={createColor}
                  projection={pageProjection(n)}
                />
              )}
              {/* The lasso loop, on the page it is being drawn on. */}
              {pageSize && lassoPath && lassoPage === n && (
                <DraftShapeOverlay
                  shape={{ kind: "lasso", pageNumber: n, path: lassoPath }}
                  color={createColor}
                  projection={pageProjection(n)}
                />
              )}
            </div>
          ))}
        </div>
        {!viewOnly && (
          <NoteSheet
            notes={noted}
            numbers={pinNumbers}
            selectedId={selectedAnnId}
            paperId={paperId}
            onSelect={(id) => {
              setSelectedAnnId(id);
              const pageIdx = noted.find((a) => a.id === id)?.anchor.zoteroPosition?.pageIndex;
              if (typeof pageIdx === "number") viewport.setPage(pageIdx + 1);
            }}
            onEdit={(id) => {
              setSelectedAnnId(id);
              selectSideTab("annotations");
            }}
          />
        )}
        </div>
        {/* The side panel stays as the reader left it when the pen comes out:
            hiding it moved the page under the pen. Focus gives the full width. */}
        {/* Collapsed, the whole column folds to one vertical tab that still
            says how many annotations wait behind it. */}
        {!viewOnly && sideCollapsed && sidePanel && (
          <span className="pdf-reader-side-rail">
          <RowButton
            aria-expanded={false}
            aria-label="Show the side panel"
            title="Show the side panel"
            onClick={toggleSide}
          >
            <span>
              {sideTab === "outline"
                ? "Outline"
                : sideTab === "references"
                ? referencesLabel
                : `Notes ${listed.length ? `(${listed.length})` : ""}`}
            </span>
          </RowButton>
          </span>
        )}
        {!viewOnly && !sideCollapsed && sidePanel && (
          <div className={`pdf-reader-side is-list-open${sideTab === "annotations" ? " is-notes" : ""}`}>
            <div className="pdf-reader-side-header">
              <ViewSwitch
                label="Sidebar view"
                className="pdf-reader-side-seg"
                value={sideTab}
                onChange={setActiveSideTab}
                options={sideTabs}
              />
              <span className="pdf-reader-side-collapse">
                <IconButton size="sm" label="Hide the side panel" aria-expanded onClick={toggleSide}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </IconButton>
              </span>
            </div>
            {sideTab === "outline" ? (
              <ReaderOutline items={outline} onNavigate={(n) => viewport.setPage(n)} />
            ) : sideTab === "references" ? (
              <ReferencesPanel
                references={refs.index.references}
                resolutions={refs.resolutions}
                pageNumber={viewport.page}
                loading={numPages > 0 && !extractionDone}
                parseFailed={(numPages === 0 || extractionDone) && refs.index.references.length === 0}
                annotations={annotations}
                onJumpToMention={(ref) => {
                  // Land on the first mention itself, not just its page: the
                  // page-only jump did nothing when the mention was on the
                  // page already shown, and left the reader hunting otherwise.
                  for (const [n, hits] of refs.index.mentionsByPage) {
                    const hit = hits.find((candidate) => candidate.refIndexes.includes(ref.index));
                    if (!hit) continue;
                    const [x1, y1, , y2] = hit.rects?.[0] ?? [];
                    if (x1 != null && y1 != null && y2 != null) {
                      onFigureTarget({ page: n, x: x1, y: y2, height: y2 - y1 });
                    } else {
                      onFigureTarget({ page: n, y: 0 });
                    }
                    return;
                  }
                  onFigureTarget({ page: ref.page, x: ref.x, y: ref.y });
                }}
              />
            ) : hasNotes ? (
              <AnnotationSidebar
                annotations={listed}
                quotationTypes={quotationTypes}
                paperTitle={paperTitle}
                selectedId={selectedAnnId}
                canEditLocal={canCreate}
                reportSections={reportSections}
                pinsByKey={pinsByKey}
                backlinks={
                  selectedAnnId ? readyCore().backlinksForAnnotation(backlinkHits, selectedAnnId) : []
                }
                onUpdateLocal={updateLocal}
                onRemoveLocal={removeLocal}
                onPinLocal={pinLocal}
                onSelect={(id) => {
                  setSelectedAnnId(id);
                  const ann = annotations.find((a) => a.id === id);
                  const pageIdx = ann?.anchor.zoteroPosition?.pageIndex;
                  if (typeof pageIdx === "number") viewport.setPage(pageIdx + 1);
                }}
              />
            ) : null}
            <ContributedSidePanels where="reader" />
          </div>
        )}
      </div>
      <ReferencePopoverHost
        refs={refs}
        onOpenInReader={(id) => void leaveAfterFlush(() => window.location.assign(readyCore().buildLocusLink({ paperId: id })))}
      />
    </div>
  );
}

/** Bring a page into view by scrolling only the reader's own scroller. */
function scrollWithin(container: HTMLElement, host: HTMLElement, block: "start" | "center") {
  const top = scrollTopFor(container.getBoundingClientRect(), container.scrollTop, host.getBoundingClientRect(), block);
  container.scrollTo({ top, behavior: "smooth" });
}

/** Mirror the ink mode into `?pen=1` so a reload or a shared link lands in it. */
function syncPenParam(on: boolean) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (on) url.searchParams.set("pen", "1");
  else url.searchParams.delete("pen");
  window.history.replaceState(window.history.state, "", url);
}

const SIDE_COLLAPSED_KEY = "wf.reader.sideCollapsed";

function readSideCollapsed(): boolean {
  return readStored(SIDE_COLLAPSED_KEY) === "1";
}

/** Private mode or blocked storage: the panel simply forgets. */
function writeSideCollapsed(collapsed: boolean) {
  writeStored(SIDE_COLLAPSED_KEY, collapsed ? "1" : "0");
}
