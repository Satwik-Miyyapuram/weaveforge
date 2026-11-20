"use client";

import { useCallback, useEffect } from "react";
import type { InkPage as InkPageModel, InkStroke } from "@weaveforge/core";
import { fromWasmInkStrokes, readyCore, toWasmInkStrokes, typedCore } from "@/lib/rust-core";
import { showToast } from "@/lib/toast";
import type { InkWorkerMessage } from "../application/capture-protocol";
import type { InkSheetInk } from "./use-ink-worker-rpc";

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
  wrapRef: React.RefObject<HTMLElement | null>;
  /** Undo, which a delete's toast offers. */
  onUndo: () => void;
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
  wrapRef,
  onUndo,
}: UseInkSelectionOptions) {
  const onLasso = useCallback(
    (path: readonly number[]) => {
      send({ type: "lasso", polygon: [...path] });
    },
    [send],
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

  const removeSelection = useCallback(() => {
    send({ type: "delete-selection" });
    setSelection([]);
    scheduleSave();
  }, [scheduleSave, send, setSelection]);

  const onDeleteSelection = useCallback(() => {
    const n = selection.length;
    removeSelection();
    showToast(`Deleted ${n} stroke${n === 1 ? "" : "s"}`, { label: "Undo", run: onUndo });
  }, [onUndo, removeSelection, selection]);

  const onCopyAsText = useCallback(async () => {
    const model = await requestModel();
    const text = readyCore().selectedText(model.lines, selection);
    if (text && typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
    }
  }, [requestModel, selection]);

  const selectedStrokes = useCallback(
    () =>
      selection
        .map((id) => sheetInk?.strokes[sheetInk.ids.indexOf(id)])
        .filter((s): s is NonNullable<typeof s> => !!s),
    [selection, sheetInk],
  );

  const onCopyStrokes = useCallback(async () => {
    const strokes = selectedStrokes();
    if (strokes.length > 0 && typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(readyCore().strokeClipText(toWasmInkStrokes(strokes)));
    }
  }, [selectedStrokes]);

  /** A cut leaves the strokes on the clipboard, so it shows no toast. */
  const onCut = useCallback(async () => {
    const strokes = selectedStrokes();
    if (strokes.length === 0) return;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(readyCore().strokeClipText(toWasmInkStrokes(strokes)));
    }
    removeSelection();
  }, [removeSelection, selectedStrokes]);

  const addPlaced = useCallback(
    (strokes: InkStroke[]) => {
      const placed = readyCore().pastedStrokesPlace(
        toWasmInkStrokes(strokes),
        toWasmInkStrokes(sheetInk?.strokes ?? []),
        pageSize,
      );
      send({ type: "add-strokes", strokes: fromWasmInkStrokes(placed) });
      scheduleSave();
    },
    [pageSize, scheduleSave, send, sheetInk],
  );

  /** The copy is stepped clear of the original, so it lands beside it. */
  const onDuplicate = useCallback(() => {
    const strokes = selectedStrokes();
    if (strokes.length > 0) addPlaced(strokes);
  }, [addPlaced, selectedStrokes]);

  const onPasteStrokes = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    const clip = readyCore().parseStrokeClip(await navigator.clipboard.readText());
    if (clip) addPlaced(fromWasmInkStrokes(clip));
  }, [addPlaced]);

  // Ctrl+C copies the lassoed strokes; a paste of them lands in whichever note has focus.
  useEffect(() => {
    const onCopy = (event: ClipboardEvent) => {
      if (!forInk(event, wrapRef.current)) return;
      const strokes = selectedStrokes();
      if (strokes.length === 0 || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", readyCore().strokeClipText(toWasmInkStrokes(strokes)));
      event.preventDefault();
    };
    const onCutEvent = (event: ClipboardEvent) => {
      if (!forInk(event, wrapRef.current)) return;
      const strokes = selectedStrokes();
      if (strokes.length === 0 || !event.clipboardData) return;
      event.clipboardData.setData("text/plain", readyCore().strokeClipText(toWasmInkStrokes(strokes)));
      event.preventDefault();
      removeSelection();
    };
    const onPaste = (event: ClipboardEvent) => {
      if (!forInk(event, wrapRef.current)) return;
      const clip = readyCore().parseStrokeClip(event.clipboardData?.getData("text/plain"));
      if (!clip) return;
      event.preventDefault();
      addPlaced(fromWasmInkStrokes(clip));
    };
    window.addEventListener("copy", onCopy);
    window.addEventListener("cut", onCutEvent);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("cut", onCutEvent);
      window.removeEventListener("paste", onPaste);
    };
  }, [addPlaced, removeSelection, selectedStrokes, wrapRef]);

  return {
    onLasso,
    onCopyStrokes,
    onMoveSelection,
    onDragSelection,
    onDeleteSelection,
    onCopyAsText,
    onCut,
    onDuplicate,
    onPasteStrokes,
  };
}
