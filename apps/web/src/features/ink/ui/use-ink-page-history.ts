"use client";

/**
 * The page's one undo log (§ink-page-history): strokes, which the worker
 * undoes, and figure edits, which the host puts back. The log follows the
 * worker's stroke count and starts empty on every page, the way the worker's
 * own history does. A flowing note is one worker page over many sheets: a
 * figure edit belongs to its sheet, so scrolling to another sheet drops the
 * figure steps and keeps the strokes'.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { FigureGeometry } from "@weaveforge/core";
import type { PageHistory, PageStep } from "@weaveforge/wasm";

import { readyCore } from "@/lib/rust-core";

export function useInkPageHistory({ depth, pageIndex, figurePage = pageIndex }: {
  /** How many steps the worker can undo, from its last history report. */
  depth: number;
  /** The worker's page. */
  pageIndex: number;
  /** The page whose figures the host shows; the worker's page when paged. */
  figurePage?: number;
}) {
  const [history, setHistory] = useState<PageHistory>(() => readyCore().emptyPageHistory());
  // Read and written synchronously, so two quick undos take two steps.
  const ref = useRef(history);
  const commit = useCallback((next: PageHistory) => {
    if (next === ref.current) return;
    ref.current = next;
    setHistory(next);
  }, []);

  useEffect(() => commit(readyCore().emptyPageHistory()), [commit, pageIndex]);
  useEffect(() => {
    const strokes = (steps: readonly PageStep[]) => steps.filter((step) => step === "stroke");
    const { undo, redo } = ref.current;
    const next = { undo: strokes(undo), redo: strokes(redo) };
    if (next.undo.length < undo.length || next.redo.length < redo.length) commit(next);
  }, [commit, figurePage]);
  useEffect(() => commit(readyCore().syncStrokeSteps(ref.current, depth)), [commit, depth]);

  const record = useCallback(
    (before: readonly FigureGeometry[], after: readonly FigureGeometry[], key: number | null) =>
      commit(readyCore().pushFigureStep(ref.current, before, after, key)),
    [commit],
  );

  const take = useCallback(
    (direction: "undo" | "redo"): PageStep | null => {
      const taken = readyCore().takePageStep(ref.current, direction);
      if (!taken) return null;
      commit(taken.history);
      return taken.step;
    },
    [commit],
  );

  return {
    canUndo: history.undo.length > 0,
    canRedo: history.redo.length > 0,
    undoSteps: history.undo.length,
    redoSteps: history.redo.length,
    record,
    take,
  };
}
