"use client";

/**
 * A flowing note's sheets while the worker holds them as one surface
 * (ink-flowing-surface.ts): the worker's merged list cut back into sheets,
 * each sheet's unchanged strokes kept as the objects already drawn. A held
 * selection is left to the canvas, which draws it where the drag has it.
 */

import { useEffect, useMemo, useRef, type RefObject } from "react";
import type { InkStroke } from "@weaveforge/core";

import type { InkWorkerMessage } from "../application/capture-protocol";
import { splitLiveSheets } from "../application/ink-flowing-surface";
import type { InkSheetInk } from "./use-ink-worker-rpc";
import { reuseStrokes } from "./use-live-sheet-ink";

export function useFlowingSheetInk({
  sheetInk,
  saved,
  count,
  height,
  selection,
  sendRef,
}: {
  /** The worker's merged list; null when the note is not flowing. */
  sheetInk: InkSheetInk | null;
  /** Every sheet's strokes as its saved chunk has them. */
  saved: ReadonlyMap<number, readonly InkStroke[]>;
  count: number;
  height: number;
  selection: readonly number[];
  sendRef: RefObject<((message: InkWorkerMessage) => void) | null>;
}): ReadonlyMap<number, readonly InkStroke[]> {
  // What each sheet drew last, so the worker's next list reuses its strokes.
  const shown = useRef<ReadonlyMap<number, readonly InkStroke[]>>(new Map());
  const sheets = useMemo(() => {
    if (!sheetInk) return saved;
    const lists = splitLiveSheets(sheetInk.strokes, sheetInk.ids, new Set(selection), height, count);
    const out = new Map<number, readonly InkStroke[]>();
    lists.forEach((list, index) => {
      out.set(index, reuseStrokes(list, shown.current.get(index) ?? saved.get(index)));
    });
    return out;
  }, [sheetInk, saved, count, height, selection]);
  useEffect(() => {
    shown.current = sheets;
  }, [sheets]);
  // Two frames on, the sheets have painted; letting go sooner blanks the stroke.
  useEffect(() => {
    if (!sheetInk) return;
    const last = sheetInk.ids[sheetInk.ids.length - 1];
    const send = () =>
      sendRef.current?.({
        type: "ink-shown",
        pageIndex: sheetInk.pageIndex,
        count: last === undefined ? 0 : last + 1,
      });
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(send);
    });
    return () => cancelAnimationFrame(frame);
  }, [sheetInk, sendRef]);
  return sheets;
}
