"use client";

/**
 * The page's gestures and history (§ink-host): a one-finger pan, a pinch, the
 * eraser's sweep, undo and redo. Each edit is a save.
 */

import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";

import type { FigureGeometry } from "@weaveforge/core";
import { fromWasmFigures, readyCore } from "@/lib/rust-core";
import type { InkWorkerMessage } from "../application/capture-protocol";
import type { PageStep } from "@weaveforge/wasm";
import { ERASER_SCREEN_RADIUS } from "./ink-page-pointer";

type Point = { x: number; y: number };

/** The eraser's reach in page units: fixed on screen, so projected at this zoom. */
export function eraserRadius(project: (clientX: number, clientY: number) => Point | null): number | undefined {
  const a = project(0, 0);
  const b = project(ERASER_SCREEN_RADIUS, 0);
  return a && b ? b.x - a.x : undefined;
}

export function useInkEditActions({
  send,
  scheduleSave,
  scrollRef,
  setZoom,
  project,
  takeStep,
  restoreFigures,
}: {
  send: (message: InkWorkerMessage) => void;
  scheduleSave: () => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  setZoom: Dispatch<SetStateAction<number>>;
  /** Client px to page units, the host's projection; sizes the eraser at this zoom. */
  project: (clientX: number, clientY: number) => Point | null;
  /** The next step off the page's undo log (§use-ink-page-history). */
  takeStep: (direction: "undo" | "redo") => PageStep | null;
  /** Put the page's figures back, without logging it. */
  restoreFigures: (figures: readonly FigureGeometry[]) => void;
}) {
  /** One finger dragged the page: scroll the other way, so the paper follows. */
  const onPan = useCallback((dx: number, dy: number) => {
    scrollRef.current?.scrollBy(-dx, -dy);
  }, [scrollRef]);

  /** Two fingers pinched: zoom, clamped like the wheel is. */
  const onPinch = useCallback((factor: number) => {
    setZoom((value) => readyCore().clampInkZoom(value * factor));
  }, [setZoom]);

  const onErase = useCallback(
    (from: Point, to: Point) => {
      send({ type: "erase", from, to, radius: eraserRadius(project) });
      scheduleSave();
    },
    [project, scheduleSave, send],
  );

  /** A stroke step is the worker's to undo; a figure step is put back here. */
  const step = useCallback(
    (direction: "undo" | "redo") => {
      const next = takeStep(direction);
      if (!next) return;
      if (next === "stroke") {
        send({ type: direction });
        scheduleSave();
      } else {
        restoreFigures(fromWasmFigures(direction === "undo" ? next.before : next.after));
      }
    },
    [restoreFigures, scheduleSave, send, takeStep],
  );
  const onUndo = useCallback(() => step("undo"), [step]);
  const onRedo = useCallback(() => step("redo"), [step]);

  return { onPan, onPinch, onErase, onUndo, onRedo };
}
