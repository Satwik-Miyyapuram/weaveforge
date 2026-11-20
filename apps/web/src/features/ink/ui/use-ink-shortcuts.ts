"use client";

/**
 * The ink keyboard, per §6.5: tools, undo, recognise, print and export, the
 * selection — and the wheel that zooms.
 *
 * A bare `p` is still the pen — only the shifted form prints. The listener is
 * on the window rather than on the canvas, because a keypress arrives wherever
 * focus sits inside the pane, and a canvas is not a focusable thing.
 */

import { useEffect } from "react";
import type { InkColour } from "@weaveforge/core";

import { readyCore, typedCore } from "@/lib/rust-core";
import { useScreenActive } from "@/lib/hooks/use-screen-active";

import type { InkWorkerMessage } from "../application/capture-protocol";
import type { InkBarTool } from "./ink-bar";

/** What the shortcuts need from the host. */
export interface InkShortcutsDeps {
  /** Tell the worker something (undo, clear the selection). */
  send: (message: InkWorkerMessage) => void;
  /** Undo and redo, the same as the bar's (§use-ink-page-history). */
  onUndo: () => void;
  onRedo: () => void;
  /** Choose the tool. */
  setTool: (tool: InkBarTool | "shape") => void;
  /** Cursor mode: the pen points instead of inking. */
  onCursor?: () => void;
  /** Choose a colour, the way the bar's swatch does. */
  onColourChange: (colour: InkColour) => void;
  /** The bar's quick colours: keys 1-5 pick these slots. */
  quickColours?: readonly InkColour[];
  /** How many strokes the lasso holds. */
  selectionCount: number;
  /** Clear the selection's state, after the worker was told. */
  clearSelection: () => void;
  /** Delete the lassoed strokes. */
  onDeleteSelection: () => void;
  /** Move the lassoed strokes by page units (the arrow keys). */
  onNudgeSelection?: (dx: number, dy: number) => void;
  /** Recognise this page. */
  recognise: () => void;
  /** Print the page. */
  onPrint: () => void;
  /** Export the page as a PNG. */
  onExportPng: () => void;
  /** Export the page as an SVG. */
  onExportSvg: () => void;
  /** The scroller the wheel zooms inside. */
  scrollRef: { current: HTMLDivElement | null };
  /** Zoom by a factor, clamped. */
  setZoom: (next: (value: number) => number) => void;
}

/** A bare key's ink meaning, shared by the note and the PDF reader (I5). */
export type InkPlainKey =
  | { kind: "tool"; tool: InkBarTool }
  | { kind: "cursor" }
  | { kind: "slot"; slot: number };

const TOOL_KEYS: Record<string, InkBarTool> = { p: "pen", h: "highlighter", e: "eraser", l: "lasso" };

export function inkPlainKey(key: string): InkPlainKey | null {
  const lower = key.toLowerCase();
  const tool = TOOL_KEYS[lower];
  if (tool) return { kind: "tool", tool };
  if (lower === "v") return { kind: "cursor" };
  if (/^[1-6]$/.test(lower)) return { kind: "slot", slot: Number(lower) - 1 };
  return null;
}

export function useInkShortcuts(deps: InkShortcutsDeps) {
  const {
    send,
    onUndo,
    onRedo,
    setTool,
    onCursor,
    onColourChange,
    quickColours,
    selectionCount,
    clearSelection,
    onDeleteSelection,
    onNudgeSelection,
    recognise,
    onPrint,
    onExportPng,
    onExportSvg,
    scrollRef,
    setZoom,
  } = deps;
  const active = useScreenActive();

  // Not while the screen is hidden behind another (`workspace-host.tsx`).
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (typedCore().isEditableReaderTarget(event.target)) return;
      if (event.metaKey || event.ctrlKey) {
        const key = event.key.toLowerCase();
        if (key === "z") {
          event.preventDefault();
          (event.shiftKey ? onRedo : onUndo)();
        } else if (key === "y" && !event.shiftKey) {
          event.preventDefault();
          onRedo();
        } else if (event.shiftKey && key === "r") {
          event.preventDefault();
          recognise();
        } else if (event.shiftKey && key === "p") {
          event.preventDefault();
          onPrint();
        } else if (event.shiftKey && key === "e") {
          event.preventDefault();
          onExportPng();
        } else if (event.shiftKey && key === "g") {
          event.preventDefault();
          onExportSvg();
        } else if (key === "+" || key === "=" || event.code === "Equal" || event.code === "NumpadAdd" || event.key === "Add") {
          event.preventDefault();
          setZoom((value) => readyCore().inkZoomIn(value));
        } else if (key === "-" || key === "_" || event.code === "Minus" || event.code === "NumpadSubtract" || event.key === "Subtract") {
          event.preventDefault();
          setZoom((value) => readyCore().inkZoomOut(value));
        } else if (key === "0" || event.code === "Digit0" || event.code === "Numpad0") {
          event.preventDefault();
          setZoom(() => 1);
        }
        return;
      }
      const plain = inkPlainKey(event.key);
      if (plain?.kind === "tool") return setTool(plain.tool);
      if (plain?.kind === "cursor") return onCursor?.();
      if (plain?.kind === "slot") {
        // The bar's quick slots when the host passes them; else the old six.
        const palette: readonly InkColour[] = quickColours ?? ["text", "accent", "warn", "good", "info", "danger"];
        const chosen = palette[plain.slot];
        if (chosen) onColourChange(chosen);
        return;
      }
      switch (event.key.toLowerCase()) {
        case "delete":
        case "backspace":
          if (selectionCount > 0) {
            event.preventDefault();
            onDeleteSelection();
          }
          break;
        case "arrowleft":
        case "arrowright":
        case "arrowup":
        case "arrowdown":
          // Arrows nudge a selection; with none they scroll the page as usual.
          if (selectionCount > 0 && onNudgeSelection) {
            event.preventDefault();
            const step = event.shiftKey ? 100 : 10;
            const key = event.key.toLowerCase();
            onNudgeSelection(
              key === "arrowleft" ? -step : key === "arrowright" ? step : 0,
              key === "arrowup" ? -step : key === "arrowdown" ? step : 0,
            );
          }
          break;
        case "escape":
          if (selectionCount > 0) {
            send({ type: "select-clear" });
            clearSelection();
          }
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    active,
    send,
    onUndo,
    onRedo,
    setTool,
    onCursor,
    onColourChange,
    quickColours,
    selectionCount,
    clearSelection,
    onDeleteSelection,
    onNudgeSelection,
    recognise,
    onPrint,
    onExportPng,
    onExportSvg,
    setZoom,
  ]);

  /** Zoom without plumbing a gesture: ⌘/Ctrl and the wheel, or the buttons. */
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      let dy = event.deltaY;
      if (event.deltaMode === 1) dy *= 24;
      else if (event.deltaMode === 2) dy *= 100;
      dy = Math.max(-200, Math.min(200, dy));
      const factor = Math.exp(-dy * 0.002);
      setZoom((value: number) => readyCore().clampInkZoom(value * factor));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
    // The scroller is what it zooms inside; it is measured once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
