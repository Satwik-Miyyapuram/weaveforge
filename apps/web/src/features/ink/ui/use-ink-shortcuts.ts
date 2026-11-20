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

export function useInkShortcuts(deps: InkShortcutsDeps) {
  const {
    send,
    onUndo,
    onRedo,
    setTool,
    onCursor,
    onColourChange,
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
      switch (event.key.toLowerCase()) {
        case "p":
          setTool("pen");
          break;
        case "h":
          setTool("highlighter");
          break;
        case "e":
          setTool("eraser");
          break;
        case "l":
          setTool("lasso");
          break;
        case "s":
          setTool("shape");
          break;
        case "v":
          onCursor?.();
          break;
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
        case "1":
        case "2":
        case "3":
        case "4":
        case "5":
        case "6": {
          const palette: InkColour[] = [
            "text",
            "accent",
            "warn",
            "good",
            "info",
            "danger",
          ];
          const chosen = palette[Number(event.key) - 1];
          if (chosen) onColourChange(chosen);
          break;
        }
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
