"use client";

/**
 * A resting lasso selection stays in the sheet's SVG, which scrolls with the
 * page; the worker's canvas follows a scroll one frame late, so a selection
 * drawn there jumps against the paper. Only while a drag carries it is the
 * selection hidden from the SVG and drawn, shifted, by the canvas. Once the
 * SVG shows it where it was dropped, the worker is told to let go of it.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { InkWorkerMessage } from "../application/capture-protocol";

const NONE: readonly number[] = [];

export interface LiftedSelection {
  /** The strokes the SVG leaves out: the selection mid-drag, else none. */
  hidden: readonly number[];
  /** A drag moved the selection: wrap the page's drag handler with this. */
  lift: () => void;
  /** The drag ended `dx, dy` from where it began. */
  land: (dx: number, dy: number) => void;
}

export function useLiftedSelection({
  selection,
  sheetInk,
  sendRef,
}: {
  selection: readonly number[];
  /** The worker's latest ink: a change after a moved drop means it has landed. */
  sheetInk: unknown;
  sendRef: RefObject<((message: InkWorkerMessage) => void) | null>;
}): LiftedSelection {
  const [lifted, setLifted] = useState(false);
  /** A moved drop waits for the worker's moved ink before the SVG shows it. */
  const landingRef = useRef(false);

  const lift = useCallback(() => setLifted(true), []);
  const land = useCallback((dx: number, dy: number) => {
    if (dx === 0 && dy === 0) setLifted(false);
    else landingRef.current = true;
  }, []);

  useEffect(() => {
    if (!landingRef.current) return;
    landingRef.current = false;
    setLifted(false);
  }, [sheetInk]);

  // A cleared or new selection is never mid-drag.
  useEffect(() => {
    landingRef.current = false;
    setLifted(false);
  }, [selection]);

  // Two frames after the SVG paints the dropped strokes, the canvas stops.
  const wasLifted = useRef(false);
  useEffect(() => {
    const was = wasLifted.current;
    wasLifted.current = lifted;
    if (lifted || !was) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => sendRef.current?.({ type: "selection-settled" }));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [lifted, sendRef]);

  return { hidden: lifted ? selection : NONE, lift, land };
}
