"use client";

/**
 * The page surface: the paper, the canvas, and the pointer routing that is not the
 * pen's.
 *
 * Presentational by design. Everything stateful — the worker, the tool, the
 * viewport — lives in {@link InkHost}, which passes the pen's handlers in. What
 * stays here is what needs to be *at* the element: the box the quadrant rule reads,
 * the coordinate projection, and the eraser's sweep, which has to know where the
 * pointer was as well as where it is.
 *
 * The eraser is not the pen: it erases rather than draws, and it must keep working
 * when the pointer is a mouse. So it is routed here and the host turns each swept
 * segment into one worker message — the pick happens off the main thread (§6.2.2),
 * which is why this component sends coordinates and not stroke indices.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { InkGesture, StrokeEdgeSplit } from "../application/parts-1";
import { readInkTuning } from "../application/ink-tuning";
import { setWetLayerAbove } from "../application/wet-layer";
import {
  claimPointer,
  ERASER_CURSOR,
  inkToolCursor,
  pointsAttribute,
  releasePointer,
  type TouchPoint,
} from "./ink-page-pointer";
import { joinPoint, samplesToEdge } from "./ink-edge-join";
import type { InkPageProps } from "./ink-page-props";
import { inkSheetRuleStyle } from "./ink-sheet-underlay";
import { openPasteMenu, useLongPress } from "./ink-paste-menu";
import { cachedRect } from "./rect-cache";
import { InkPageBreak } from "./ink-page-static";
import { readyCore, typedCore } from "@/lib/rust-core";
import { FingerPan } from "@/lib/finger-pan";
import { CrtGlassAround } from "@/lib/theme/crt-glass";

/** The selection box's margin around its strokes, in page units: drawn and hit alike. */
const SELECTION_PAD = 20;

export type { InkPageProps } from "./ink-page-props";

/** A figure's corner, for the resize hit-test. */
type FigureCorner = "nw" | "ne" | "se" | "sw";

export function InkPage({
  pageIndex,
  pageSize,
  scale,
  ink,
  paper,
  tool,
  project,
  penHandlers,
  canvasRef,
  sheetRef,
  view,
  onErase,
  onLasso,
  selectionBounds,
  onMoveSelection,
  onClearSelection,
  onDragSelection,
  penOnly,
  penSeen,
  onPan,
  onPinch,
  onDropFile,
  below,
  figures = [],
  onFigureChange,
  onFigureActivate,
  onFigureDrop,
  editingFigure = null,
  above,
  selectionActions,
  ensurePage,
  penActive,
  seamless = false,
  cursorMode = false,
  cursorPans = false,
  loading = false,
  onPaste,
}: InkPageProps) {
  /** In cursor mode a held press opens the Paste menu, the way a right-click does. */
  const longPress = useLongPress(cursorMode && onPaste ? (at) => openPasteMenu(at, onPaste) : null);
  /** The last erase position, so a sweep is one segment per move and not a point. */
  const lastErase = useRef<{ x: number; y: number } | null>(null);
  /** Whether an image or PDF file is currently being dragged over the sheet. */
  const [isDragOver, setIsDragOver] = useState(false);
  /** Where a cursor-mode drag on a board last was, while it pans. */
  const panFrom = useRef<{ id: number; x: number; y: number } | null>(null);
  /** The lasso path in page units, while it is being drawn. */
  const lasso = useRef<number[]>([]);
  /** The lasso as drawn so far, mirrored into state so the overlay can show it. */
  const [lassoPath, setLassoPath] = useState<readonly number[] | null>(null);
  const lassoFrame = useRef<number | null>(null);
  /** Where a selection drag began, while one is in progress. */
  const drag = useRef<{ x: number; y: number } | null>(null);
  /**
   * The box as of the latest render: a press may flip the live sheet
   * (`ensurePage`) and re-render before it hit-tests, moving the box.
   */
  const boundsRef = useRef(selectionBounds);
  boundsRef.current = selectionBounds;
  /** The selection's live offset during a drag, in page units, for the overlay. */
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(
    null,
  );
  /**
   * A figure drag in progress, by the figure's index and its corner — `null`
   * corner is a move. The `from` point and box are where the gesture began,
   * so each move is a placement against the origin rather than a delta of
   * deltas. The pen never starts one of these: it draws (a pen over a
   * photograph is a note), and this is the mouse's and the trackpad's path.
   */
  const figureDrag = useRef<{
    index: number;
    corner: FigureCorner | null;
    from: { x: number; y: number };
    box: { x: number; y: number; w: number; h: number };
  } | null>(null);
  /**
   * Fingers on the surface. One finger pans when touch is not drawing — a pen
   * has been seen, or the guard is up — and two fingers always pinch, whatever
   * the tool. The pen's own gate still sees the touch-down that starts a pinch,
   * so a finger stroke that was in progress is cancelled the way a palm is.
   */
  const touches = useRef(new Map<number, TouchPoint>());
  const gesture = useRef<"none" | "pan" | "pinch">("none");

  const width = Math.max(1, Math.round(pageSize.width * scale));
  const height = Math.max(1, Math.round(pageSize.height * scale));
  // The whole pane, not the sheet's part of it: the canvas is docked to the
  // scroller's viewport (see the render below), so the neighbouring pages'
  // visible parts are its surface too.
  const viewWidth = Math.max(1, Math.round(view.width));
  const viewHeight = Math.max(1, Math.round(view.height));
  const fingerPans = penOnly || penSeen;

  /** One overlay update per frame, however fast the pointer reports. */
  const publishLasso = useCallback(() => {
    if (lassoFrame.current !== null) return;
    lassoFrame.current = requestAnimationFrame(() => {
      lassoFrame.current = null;
      setLassoPath(lasso.current.length >= 4 ? [...lasso.current] : null);
    });
  }, []);

  /** One finger's pan: follows the finger, and a flick glides on after it lifts. */
  const onPanRef = useRef(onPan);
  onPanRef.current = onPan;
  const [fling] = useState(() => new FingerPan((dx, dy) => onPanRef.current?.(-dx, -dy)));

  useEffect(() => () => {
    if (lassoFrame.current !== null) {
      cancelAnimationFrame(lassoFrame.current);
      lassoFrame.current = null;
    }
    fling.stop();
  }, [fling]);

  const touchDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): boolean => {
      fling.stop();
      const map = touches.current;
      map.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (map.size >= 2) {
        // The gate is told about the second finger so it drops the first as a
        // palm; from here on neither finger draws.
        if (gesture.current !== "pan" && !fingerPans) {
          penHandlers.onPointerDown(event);
        }
        gesture.current = "pinch";
        claimPointer(event);
        return true;
      }
      if (fingerPans) {
        gesture.current = "pan";
        claimPointer(event);
        return true;
      }
      gesture.current = "none";
      return false;
    },
    [fingerPans, fling, penHandlers],
  );

  const touchMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): boolean => {
      const map = touches.current;
      const was = map.get(event.pointerId);
      if (!was) return false;
      const now = { x: event.clientX, y: event.clientY };
      if (gesture.current === "pinch" && map.size >= 2) {
        const other = [...map.entries()].find(
          ([id]) => id !== event.pointerId,
        )![1];
        const before = Math.hypot(was.x - other.x, was.y - other.y);
        const after = Math.hypot(now.x - other.x, now.y - other.y);
        const midBefore = { x: (was.x + other.x) / 2, y: (was.y + other.y) / 2 };
        const midAfter = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 };
        map.set(event.pointerId, now);
        event.preventDefault();
        if (before > 0 && after > 0 && Math.abs(after - before) > 0.01) {
          onPinch?.(after / before, midAfter.x, midAfter.y);
        }
        const dx = midAfter.x - midBefore.x;
        const dy = midAfter.y - midBefore.y;
        if (dx !== 0 || dy !== 0) onPan?.(dx, dy);
        return true;
      }
      if (gesture.current === "pan") {
        map.set(event.pointerId, now);
        event.preventDefault();
        fling.move(now.x - was.x, now.y - was.y);
        return true;
      }
      return false;
    },
    [fling, onPan, onPinch],
  );

  const touchUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): boolean => {
      const map = touches.current;
      if (!map.has(event.pointerId)) return false;
      map.delete(event.pointerId);
      const handled = gesture.current !== "none";
      // The last finger off a pan: the page glides on at the flick's speed.
      if (map.size === 0 && gesture.current === "pan") fling.release();
      if (map.size === 0) gesture.current = "none";
      // A pinch that loses a finger becomes a pan rather than a stroke: the
      // remaining finger was never a pen.
      else if (gesture.current === "pinch") gesture.current = "pan";
      if (handled) releasePointer(event);
      return handled;
    },
    [fling],
  );

  /** Each pointer's route from down to up; shared with the reader. */
  const inkGesture = useRef(new InkGesture(ERASER_CURSOR));
  /** A finger that landed on a figure and selected it: nothing to draw. */
  const figureTap = useRef(false);
  /** The last two presses in page units: a double-click opens a figure only if both were on it. */
  const presses = useRef<{ x: number; y: number }[]>([]);

  /**
   * The figure a pointer-down at `at` is over, and which corner — the corner
   * test runs first because a corner is inside the box too. Corners are in
   * CSS pixels (12, about the smallest a hand can own) converted to page
   * units, and generous: a hit is `corner + slack`, half the corner again.
   */
  const figureAt = useCallback(
    (at: { x: number; y: number }):
      | { index: number; corner: FigureCorner | null }
      | null => {
      const hit = typedCore().figureCornerHit(scale);
      for (let index = figures.length - 1; index >= 0; index -= 1) {
        const one = figures[index];
        if (!one || index === editingFigure) continue;
        const nw = Math.hypot(at.x - one.x, at.y - one.y) <= hit;
        const ne = Math.hypot(at.x - (one.x + one.w), at.y - one.y) <= hit;
        const se =
          Math.hypot(at.x - (one.x + one.w), at.y - (one.y + one.h)) <= hit;
        const sw = Math.hypot(at.x - one.x, at.y - (one.y + one.h)) <= hit;
        if (nw || ne || se || sw) {
          return { index, corner: nw ? "nw" : ne ? "ne" : se ? "se" : "sw" };
        }
        if (
          at.x >= one.x &&
          at.x <= one.x + one.w &&
          at.y >= one.y &&
          at.y <= one.y + one.h
        ) {
          return { index, corner: null };
        }
      }
      return null;
    },
    [editingFigure, figures, scale],
  );

  /** The stroke against the live sheet's top and bottom; shared with the reader. */
  const edge = useRef(new StrokeEdgeSplit());
  /** Where the last stroke left its sheet, so the next page's stroke starts there. */
  const exitAt = useRef<{ x: number; y: number } | null>(null);

  /** The same pointer event moved to `at`. */
  const atPoint = (
    event: React.PointerEvent<HTMLCanvasElement>,
    at: { x: number; y: number },
  ): React.PointerEvent<HTMLCanvasElement> =>
    // The synthetic event is a plain object, so a prototype-chained copy
    // works; the native one is not (its getters reject a foreign `this`),
    // and the capture reads the sample's position from the synthetic one.
    Object.create(event, { clientX: { value: at.x }, clientY: { value: at.y } }) as React.PointerEvent<HTMLCanvasElement>;

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      longPress.down(event);
      if (event.pointerType === "touch" && touchDown(event)) return;
      edge.current.begin({ x: event.clientX, y: event.clientY });
      // Before anything projects: the page under the pointer becomes the live
      // one, so `project` below measures the sheet that is about to be drawn on.
      ensurePage?.(event.clientX, event.clientY);
      const pressed = project(event.clientX, event.clientY);
      presses.current = pressed ? [...presses.current.slice(-1), pressed] : [];
      let figureHit: { index: number; corner: FigureCorner | null; from: { x: number; y: number } } | null = null;
      // The pen's back tip erases whatever the bar says (eraser-tip.ts): the
      // decision is made once, here, and the route keeps it to the end.
      const route = inkGesture.current.down(event, {
        tool: cursorMode ? "draw" : tool === "eraser" ? "eraser" : tool === "lasso" ? "lasso" : "draw",
        tipErases: !cursorMode && tool !== "lasso",
        // A mouse over a figure reaches the figure, not the ink: with a writing
        // tool the mouse drags the figure, the same division of labour as the
        // pen (notes) and the hand (paper). Alt reaches the ink under it.
        intercept: () => {
          if ((event.pointerType !== "mouse" && !cursorMode) || event.altKey || !onFigureChange) return false;
          const at = project(event.clientX, event.clientY);
          const hit = at !== null ? figureAt(at) : null;
          if (hit && at && figures[hit.index]) figureHit = { ...hit, from: at };
          return figureHit !== null;
        },
        // Down inside the selected box is a drag; anywhere else starts a new loop.
        hitSelection: () => {
          const at = project(event.clientX, event.clientY);
          const b = boundsRef.current;
          const p = SELECTION_PAD;
          return !!(at && b && at.x >= b[0] - p && at.x <= b[2] + p && at.y >= b[1] - p && at.y <= b[3] + p);
        },
      });
      // Any press but a drag of the box ends the selection: a new loop, a tap
      // outside it, or the pen writing elsewhere never leaves the old box up.
      if (boundsRef.current && route !== "drag") onClearSelection?.();
      if (route === "erase") {
        const at = project(event.clientX, event.clientY);
        if (!at) return;
        lastErase.current = at;
        claimPointer(event);
        onErase(at, at);
        return;
      }
      if (route === "intercept" && figureHit) {
        const { index, corner, from } = figureHit;
        const one = figures[index]!;
        claimPointer(event);
        // Selecting is the click; the drag that may follow is a bonus.
        onFigureActivate?.(index);
        figureDrag.current = {
          index,
          corner,
          from,
          box: { x: one.x, y: one.y, w: one.w, h: one.h },
        };
        return;
      }
      if (route === "drag" || route === "lasso") {
        const at = project(event.clientX, event.clientY);
        if (!at) return;
        claimPointer(event);
        if (route === "drag") {
          drag.current = at;
          setDragOffset({ x: 0, y: 0 });
          return;
        }
        lasso.current = [at.x, at.y];
        publishLasso();
        return;
      }
      if (cursorMode) {
        // A pointer, not a nib: a press off every figure starts nothing,
        // except on a board, where it grabs the view.
        inkGesture.current.up(event.pointerId);
        if (cursorPans) {
          claimPointer(event);
          panFrom.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }
        return;
      }
      // The canvas's parent is its dock: raised over the sheet for the stroke.
      setWetLayerAbove(event.currentTarget.parentElement, true, readInkTuning().wetLayerAboveSvg);
      penHandlers.onPointerDown(event);
    },
    [
      cursorMode,
      cursorPans,
      ensurePage,
      figureAt,
      figures,
      longPress,
      onClearSelection,
      onErase,
      onFigureActivate,
      onFigureChange,
      penHandlers,
      project,
      publishLasso,
      tool,
      touchDown,
    ],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      inkGesture.current.hover(event);
      longPress.move(event);
      if (event.pointerType === "touch" && touchMove(event)) return;
      if (figureTap.current) return;
      const pan = panFrom.current;
      if (pan && pan.id === event.pointerId) {
        event.preventDefault();
        onPan?.(event.clientX - pan.x, event.clientY - pan.y);
        panFrom.current = { id: pan.id, x: event.clientX, y: event.clientY };
        return;
      }
      const route = inkGesture.current.route(event.pointerId);
      if (route === "erase") {
        if (!lastErase.current) return;
        event.preventDefault();
        const at = project(event.clientX, event.clientY);
        if (!at) return;
        // One segment per move rather than one point: a 240 Hz pen moves several
        // millimetres between events, and a point query per event would leave
        // un-erased gaps along the sweep.
        const prev = lastErase.current;
        onErase(prev, at);
        lastErase.current = at;
        return;
      }
      const held = figureDrag.current;
      if (held) {
        event.preventDefault();
        const at = project(event.clientX, event.clientY);
        if (!at) return;
        const dx = at.x - held.from.x;
        const dy = at.y - held.from.y;
        if (held.corner === null) {
          // A move keeps the box and goes where the pointer goes. Sideways it
          // is clamped to the paper; up and down it may leave the page for
          // the one above or below, and the drop decides where it lands
          // (§useFigureDrop).
          onFigureChange?.(held.index, {
            x: Math.round(
              Math.min(
                Math.max(held.box.x + dx, -held.box.w / 2),
                pageSize.width - held.box.w / 2,
              ),
            ),
            y: Math.round(held.box.y + dy),
            w: held.box.w,
            h: held.box.h,
          });
          return;
        }
        // A corner resize: the opposite corner holds still and the aspect
        // holds unless Shift is held, which is a deliberate distortion.
        onFigureChange?.(held.index, typedCore().resizeFigureBox(held.box, held.corner, dx, dy, { free: event.shiftKey }));
        return;
      }
      if (tool === "lasso" || route === "lasso" || route === "drag") {
        event.preventDefault();
        const at = project(event.clientX, event.clientY);
        if (!at) return;
        if (drag.current) {
          const dx = at.x - drag.current.x;
          const dy = at.y - drag.current.y;
          setDragOffset({ x: dx, y: dy });
          // The strokes follow the box: the worker draws them shifted.
          onDragSelection?.(dx, dy);
          return;
        }
        if (lasso.current.length === 0) return;
        lasso.current.push(at.x, at.y);
        publishLasso();
        return;
      }
      // A flowing note is one surface: the stroke goes on past the seam, whole,
      // and stays on the sheet it started on (ink-seam-overflow.ts).
      // Otherwise a stroke that leaves the live sheet is cut at its top or bottom edge,
      // and the pen's travel through the gap between pages leaves no mark. The
      // page under the pen becomes the live one, and the stroke starts again
      // where the pen crosses onto it. Sideways the paper is open: the writing
      // margin is part of the sheet.
      if (route === "draw" && ensurePage && !seamless && (penActive?.() || edge.current.outside)) {
        const box = sheetRef.current ? cachedRect(sheetRef.current) : undefined;
        const area = box ? { left: -Infinity, right: Infinity, top: box.top, bottom: box.bottom } : null;
        const step = edge.current.move({ x: event.clientX, y: event.clientY }, area);
        if (step.kind === "exit") {
          exitAt.current = step.at;
          // The lift adds no point: the move's samples up to the edge, and the
          // crossing itself, go first so the stroke ends on the edge.
          const native = event.nativeEvent as PointerEvent;
          const samples = samplesToEdge(
            native.getCoalescedEvents?.() ?? [],
            box!,
            step.at,
            event,
          );
          penHandlers.onPointerMove(
            Object.create(atPoint(event, step.at), { edgeSamples: { value: samples } }),
          );
          penHandlers.onPointerUp(
            Object.create(atPoint(event, step.at), { endsOnEdge: { value: true } }),
          );
          ensurePage(event.clientX, event.clientY);
          return;
        }
        if (step.kind === "outside") {
          ensurePage(event.clientX, event.clientY);
          return;
        }
        if (step.kind === "enter") {
          // Pages that abut: the stroke picks up exactly where it left the old
          // sheet, and this move's samples are on the new page, so they draw.
          const joined = box ? joinPoint(exitAt.current, box) : null;
          exitAt.current = null;
          if (joined) {
            penHandlers.onPointerDown(atPoint(event, joined));
            penHandlers.onPointerMove(event);
            return;
          }
          // Not forwarded as a move: its coalesced samples lie in the gap.
          penHandlers.onPointerDown(atPoint(event, step.at));
          return;
        }
      } else {
        edge.current.begin({ x: event.clientX, y: event.clientY });
        exitAt.current = null;
      }
      penHandlers.onPointerMove(event);
    },
    [
      ensurePage,
      longPress,
      penActive,
      seamless,
      sheetRef,
      onDragSelection,
      onErase,
      onFigureChange,
      onPan,
      pageSize.width,
      penHandlers,
      project,
      publishLasso,
      tool,
      touchMove,
    ],
  );

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      longPress.up();
      const route = inkGesture.current.up(event.pointerId);
      edge.current.end();
      setWetLayerAbove(event.currentTarget.parentElement, false, true);
      if (event.pointerType === "touch" && touchUp(event)) return;
      if (panFrom.current?.id === event.pointerId) {
        panFrom.current = null;
        releasePointer(event);
        return;
      }
      if (figureTap.current) {
        figureTap.current = false;
        releasePointer(event);
        return;
      }
      if (figureDrag.current) {
        // The move already wrote each placement as it happened; all that is
        // left is to let go, and to say where it was let go of — a move past
        // the page's edge lands on the page it was dropped on.
        const held = figureDrag.current;
        figureDrag.current = null;
        releasePointer(event);
        if (held.corner === null) onFigureDrop?.(held.index);
        return;
      }
      if (route === "erase") {
        lastErase.current = null;
        releasePointer(event);
        return;
      }
      if (tool === "lasso" || route === "lasso" || route === "drag") {
        releasePointer(event);
        const from = drag.current;
        if (from) {
          drag.current = null;
          setDragOffset(null);
          // The move is one worker message at the end, so it is one undo entry.
          const to =
            event.type === "pointercancel"
              ? from
              : project(event.clientX, event.clientY);
          const dx = to ? to.x - from.x : 0;
          const dy = to ? to.y - from.y : 0;
          // Always, even by nothing: it ends the worker's drag preview.
          onMoveSelection?.(dx, dy);
          // A move is the selection's job done; a tap inside keeps it for the chip.
          if (dx !== 0 || dy !== 0) onClearSelection?.();
          return;
        }
        const path = lasso.current;
        lasso.current = [];
        publishLasso();
        if (path.length >= 6) onLasso?.(path);
        return;
      }
      if (cursorMode) return;
      // A palm or touch cancel discards what was drawn; a pen cancel is a lift that keeps it.
      if (event.type === "pointercancel" && event.pointerType !== "pen") {
        penHandlers.onPointerCancel(event);
      } else {
        penHandlers.onPointerUp(event);
      }
    },
    [cursorMode, longPress, onClearSelection, onFigureDrop, onLasso, onMoveSelection, penHandlers, project, publishLasso, tool, touchUp],
  );

  // One table for both surfaces that carry ink (`ink-page-pointer.ts`), so the
  // eraser and the ink dot are the same on a sheet and a paper.
  const cursor = loading ? "progress" : cursorMode ? (cursorPans ? "grab" : "default") : inkToolCursor(tool, ink);

  // The overlay is drawn in page units and scaled by the viewBox, so the lasso
  // and the selection box need no projection of their own.
  const box = selectionBounds;
  const shift = dragOffset ?? { x: 0, y: 0 };

  return (
    <div
      className="ink-page ink-page-live"
      data-page={pageIndex}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      // Here, not on the sheet: the live canvas covers the sheet, so a file
      // dropped on the page lands on the canvas and bubbles up to this.
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!isDragOver) setIsDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file && onDropFile)
          onDropFile(file, project(e.clientX, e.clientY));
      }}
    >
      {/*
        The canvas's dock: sticky at the top of the rail's full-height live
        layer, so the canvas covers the pane wherever the scroll is — over
        this sheet, the gap, and the next page's visible part alike. A pen
        that lands anywhere in the pane lands on the canvas, never on the
        static ink beneath, where the browser would read a pen-down as the
        start of a scroll. `touch-action: none` ensures the browser never
        attempts to interpret drawing gestures as scrolling or panning,
        preventing Chromium from dispatching pointercancel and dropping ink
        strokes (§3.3).
      */}
      <div className="ink-canvas-dock">
        <CrtGlassAround target={canvasRef} />
        <canvas
          ref={canvasRef}
          className="ink-canvas"
          aria-busy={loading || undefined}
          style={{
            width: `${viewWidth}px`,
            height: `${viewHeight}px`,
            touchAction: "none",
            cursor,
          }}
          width={viewWidth}
          height={viewHeight}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onPointerLeave={(event) => inkGesture.current.leave(event.pointerId)}
          onDoubleClick={(event) => {
            // The double-click is the figure's controls: a click the figure
            // can receive, because a single one is a drag the page routes.
            const at = project(event.clientX, event.clientY);
            if (!at || presses.current.length < 2) return;
            const hit = readyCore().doubleClickFigure(figures, [...presses.current, at], editingFigure);
            if (hit !== null) onFigureActivate?.(hit);
          }}
          onContextMenu={(event) => (onPaste ? openPasteMenu(event, onPaste) : event.preventDefault())}
          aria-label={`Ink page ${pageIndex + 1}, drawing surface`}
          role="img"
        />
      </div>
      {/* The sheet, at its slot: `--ink-slot-top` is set by the rail. */}
      <div className="ink-page-row">
      <div
        ref={sheetRef}
        className={`ink-sheet paper-${paper}${isDragOver ? " is-drag-over" : ""}`}
        style={{ width: `${width}px`, height: `${height}px`, ...inkSheetRuleStyle(scale) }}
      >
      <InkPageBreak index={pageIndex} width={width} seamless={seamless} />
      {below}
      {above}
      {(lassoPath || box) && (
        <svg
          className="ink-overlay"
          aria-hidden="true"
          width={width}
          height={height}
          viewBox={`0 0 ${pageSize.width} ${pageSize.height}`}
          preserveAspectRatio="none"
        >
          {lassoPath && (
            <polyline
              className="ink-lasso"
              points={pointsAttribute(lassoPath)}
              vectorEffect="non-scaling-stroke"
            />
          )}
          {box && (
            <rect
              className="ink-selection"
              x={box[0] + shift.x - SELECTION_PAD}
              y={box[1] + shift.y - SELECTION_PAD}
              width={Math.max(1, box[2] - box[0] + 2 * SELECTION_PAD)}
              height={Math.max(1, box[3] - box[1] + 2 * SELECTION_PAD)}
              rx={12}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      )}
      {box && selectionActions ? (
        <div
          className="ink-selection-chip-anchor"
          style={{
            left: `${((box[2] + shift.x + SELECTION_PAD) * width) / pageSize.width}px`,
            top: `${((box[1] + shift.y - SELECTION_PAD) * height) / pageSize.height}px`,
          }}
        >
          {selectionActions}
        </div>
      ) : null}
      </div>
      </div>
    </div>
  );
}
