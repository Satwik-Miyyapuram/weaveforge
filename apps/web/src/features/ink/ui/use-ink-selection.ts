"use client";

import { useCallback, useEffect } from "react";
import type { InkPage as InkPageModel } from "@weaveforge/core";
import { fromWasmInkStrokes, readyCore, toWasmInkStrokes, typedCore } from "@/lib/rust-core";
import type { InkWorkerMessage } from "../application/capture-protocol";
import { shiftY } from "../application/ink-flowing-surface";
import type { InkSheetInk } from "./use-ink-worker-rpc";
import { reportFailure } from "./report-failure";
import { strokeClipFromHtml, writeStrokeClip } from "./ink-stroke-clip";

export interface UseInkSelectionOptions {
  send: (message: InkWorkerMessage) => void;
  scheduleSave: () => void;
  selection: readonly number[];
  setSelection: React.Dispatch<React.SetStateAction<number[]>>;
  setSelectionBounds: React.Dispatch<React.SetStateAction<readonly [number, number, number, number] | null>>;
  requestModel: () => Promise<InkPageModel>;
  /** The page's strokes by buffer id, which the selection's indices name. */
  sheetInk: InkSheetInk | null;
  pageSize: { width: number; height: number };
  /**
   * The live sheet's top on the worker's page: a flowing note's sheets are
   * one page there (ink-flowing-surface.ts), so the lasso is moved down to
   * it and a copy or paste is moved back to the sheet's own space.
   */
  sheetOriginY?: number;
  wrapRef: React.RefObject<HTMLElement | null>;
  /** Shows a failed copy to the user (F97-P2-30). */
  onError: (message: string) => void;
}

/** A clipboard event the note should answer: focus is in it, not in a text field. */
function forInk(event: ClipboardEvent, wrap: HTMLElement | null): boolean {
  if (typedCore().isEditableReaderTarget(event.target)) return false;
  return !!wrap && wrap.contains(document.activeElement);
}

export function useInkSelection({
  send,
  scheduleSave,
  selection,
  setSelection,
  setSelectionBounds,
  requestModel,
  sheetInk,
  pageSize,
  sheetOriginY = 0,
  wrapRef,
  onError,
}: UseInkSelectionOptions) {
  const onLasso = useCallback(
    (path: readonly number[]) => {
      send({ type: "lasso", polygon: path.map((v, i) => (i % 2 === 1 ? v + sheetOriginY : v)) });
    },
    [send, sheetOriginY],
  );

  /** The selection moved by `dx, dy`: the worker translates it, the box follows. */
  const onMoveSelection = useCallback(
    (dx: number, dy: number) => {
      send({ type: "move-selection", dx, dy });
      if (dx === 0 && dy === 0) return;
      setSelectionBounds((b) =>
        b ? [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy] : b,
      );
      scheduleSave();
    },
    [scheduleSave, send, setSelectionBounds],
  );

  /** The selection is being dragged: the worker shows it shifted, nothing moves yet. */
  const onDragSelection = useCallback(
    (dx: number, dy: number) => send({ type: "drag-selection", dx, dy }),
    [send],
  );

  const onDeleteSelection = useCallback(() => {
    send({ type: "delete-selection" });
    setSelection([]);
    scheduleSave();
  }, [scheduleSave, send, setSelection]);

  const onCopyAsText = useCallback(
    () =>
      reportFailure(
        async () => {
          const model = await requestModel();
          const text = readyCore().selectedText(model.lines, selection);
          if (text && typeof navigator !== "undefined" && navigator.clipboard) {
            await navigator.clipboard.writeText(text);
          }
        },
        "The text could not be copied",
        onError,
      ),
    [onError, requestModel, selection],
  );

  const selectedStrokes = useCallback(
    () =>
      selection
        .map((id) => sheetInk?.strokes[sheetInk.ids.indexOf(id)])
        .filter((s): s is NonNullable<typeof s> => !!s)
        .map((s) => shiftY(s, -sheetOriginY)),
    [selection, sheetInk, sheetOriginY],
  );

  const onCopyStrokes = useCallback(
    () =>
      reportFailure(
        async () => {
          const strokes = selectedStrokes();
          if (strokes.length > 0 && typeof navigator !== "undefined" && navigator.clipboard) {
            await writeStrokeClip(strokes);
          }
        },
        "The strokes could not be copied",
        onError,
      ),
    [onError, selectedStrokes],
  );

  // Ctrl+C copies the lassoed strokes; a paste of them lands in whichever note has focus.
  useEffect(() => {
    const onCopy = (event: ClipboardEvent) => {
      if (!forInk(event, wrapRef.current)) return;
      const strokes = selectedStrokes();
      if (strokes.length === 0 || !event.clipboardData) return;
      // The clip text now, then the picture with it inside once it is drawn.
      event.clipboardData.setData("text/plain", readyCore().strokeClipText(toWasmInkStrokes(strokes)));
      event.preventDefault();
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        void reportFailure(() => writeStrokeClip(strokes), "The strokes could not be copied", onError);
      }
    };
    const onPaste = (event: ClipboardEvent) => {
      if (!forInk(event, wrapRef.current)) return;
      const data = event.clipboardData;
      const clip = readyCore().parseStrokeClip(strokeClipFromHtml(data?.getData("text/html")) ?? data?.getData("text/plain"));
      if (!clip) return;
      const strokes = fromWasmInkStrokes(clip);
      event.preventDefault();
      const placed = readyCore().pastedStrokesPlace(
        toWasmInkStrokes(strokes),
        toWasmInkStrokes((sheetInk?.strokes ?? []).map((s) => shiftY(s, -sheetOriginY))),
        pageSize,
      );
      send({ type: "add-strokes", strokes: fromWasmInkStrokes(placed).map((s) => shiftY(s, sheetOriginY)) });
      scheduleSave();
    };
    window.addEventListener("copy", onCopy);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("paste", onPaste);
    };
  }, [onError, pageSize, scheduleSave, selectedStrokes, send, sheetInk, sheetOriginY, wrapRef]);

  return {
    onLasso,
    onCopyStrokes,
    onMoveSelection,
    onDragSelection,
    onDeleteSelection,
    onCopyAsText,
  };
}
