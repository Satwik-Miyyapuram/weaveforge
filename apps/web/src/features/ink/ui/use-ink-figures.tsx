"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  type FigureGeometry,
} from "@weaveforge/core";

import { InkFigureEditor } from "./ink-figures";
import { readyCore, typedCore } from "@/lib/rust-core";

/**
 * The figures on the page being looked at (§figure): images placed on the
 * paper, as many as wanted, moved and resized by hand. The text layer is the
 * model — `withInkPageFigures` reads and writes the block — and this state is
 * only its mirror for rendering, kept in step on every page change and every
 * drag's end.
 *
 * Out of the host so the host is the wiring between hooks and not also the
 * arithmetic of one of them: every edit the surface or the editor reports
 * ends in one `onFiguresChange`, which writes the block back and saves.
 */
export function useInkFigures(deps: {
  textPagesRef: { current: string[] };
  pageIndexRef: { readonly current: number };
  scheduleSave: () => void;
  /**
   * Each edit, for the page's undo log (§use-ink-page-history). `key` is the
   * pointer press it came in, so one drag is one step; `null` off a press.
   */
  onStep?: (before: readonly FigureGeometry[], after: readonly FigureGeometry[], key: number | null) => void;
}) {
  const { textPagesRef, pageIndexRef, scheduleSave, onStep } = deps;
  const [figures, setFigures] = useState<readonly FigureGeometry[]>([]);
  const figuresRef = useRef<readonly FigureGeometry[]>([]);
  figuresRef.current = figures;
  /**
   * The figure whose controls are open, by index into `figures` — `null`
   * when none are. The controls are the only figure DOM above the canvas,
   * because they are the only part that takes its own pointer events.
   */
  const [figureControls, setFigureControls] = useState<number | null>(null);
  /**
   * The figure to select once the next page loads: a figure dropped onto
   * another page stays selected there, the way it was while it was dragged.
   * Read once by the page change (§use-ink-page-lifecycle), then cleared.
   */
  const pendingControlsRef = useRef<number | null>(null);
  const takePendingControls = useCallback(() => {
    const index = pendingControlsRef.current;
    pendingControlsRef.current = null;
    return index;
  }, []);

  /** The press under way, if any: every change it makes is one undo step. */
  const pressRef = useRef({ id: 0, held: false });
  useEffect(() => {
    const down = () => {
      pressRef.current = { id: pressRef.current.id + 1, held: true };
    };
    const up = () => {
      pressRef.current = { ...pressRef.current, held: false };
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);

  /** Put the page's figures to `next`: the block, the mirror and a save. */
  const restoreFigures = useCallback(
    (next: readonly FigureGeometry[]) => {
      // Ahead of the render, so a second change before it starts from here.
      figuresRef.current = next;
      setFigures(next);
      // An undo can take away the figure whose controls are open.
      setFigureControls(null);
      const text = textPagesRef.current[pageIndexRef.current] ?? "";
      textPagesRef.current[pageIndexRef.current] = typedCore().withInkPageFigures(text, next);
      scheduleSave();
    },
    [pageIndexRef, scheduleSave, textPagesRef],
  );

  /** A figure's placement changed: write the block back, save, and log it. */
  const onFiguresChange = useCallback(
    (next: readonly FigureGeometry[]) => {
      const before = figuresRef.current;
      const press = pressRef.current;
      setFigures(next);
      figuresRef.current = next;
      const text = textPagesRef.current[pageIndexRef.current] ?? "";
      textPagesRef.current[pageIndexRef.current] = typedCore().withInkPageFigures(text, next);
      scheduleSave();
      onStep?.(before, next, press.held ? press.id : null);
    },
    [onStep, pageIndexRef, scheduleSave, textPagesRef],
  );

  /** The surface reports a placement; the text layer is the model. */
  const onFigureChange = useCallback(
    (index: number, geometry: Partial<FigureGeometry>) => {
      onFiguresChange(
        figuresRef.current.map((one, i) => (i === index ? { ...one, ...geometry } : one)),
      );
    },
    [onFiguresChange],
  );

  return {
    figures,
    figuresRef,
    setFigures,
    figureControls,
    setFigureControls,
    pendingControlsRef,
    takePendingControls,
    onFiguresChange,
    onFigureChange,
    restoreFigures,
  };
}

/**
 * A figure let go of after a move (§figure). A drag may carry a figure past
 * its page's edge: when its middle ends up on another page, it moves there —
 * out of this page's block, into that page's, measured from that page's
 * corner so it stays exactly where it was dropped — and that page becomes the
 * live one with the figure still selected. Dropped anywhere else (the gap,
 * past the first or the last page) it parks against its own page's edge.
 */
export function useFigureDrop(deps: {
  state: ReturnType<typeof useInkFigures>;
  textPagesRef: { current: string[] };
  sheetRef: { readonly current: HTMLElement | null };
  scale: number;
  pageSize: { width: number; height: number };
  pageIndex: number;
  pageSlotAt: (clientY: number) => { index: number; left: number; top: number } | null;
  goToPage: (target: number) => boolean;
}) {
  const { state, textPagesRef, sheetRef, scale, pageSize, pageIndex, pageSlotAt, goToPage } = deps;
  const { figuresRef, onFiguresChange, pendingControlsRef } = state;
  return useCallback(
    (index: number) => {
      const one = figuresRef.current[index];
      const sheet = sheetRef.current?.getBoundingClientRect();
      if (!one || !sheet) return;
      const middle = sheet.top + (one.y + one.h / 2) * scale;
      const slot = middle < sheet.top || middle > sheet.bottom ? pageSlotAt(middle) : null;
      if (!slot || slot.index === pageIndex) {
        const parked = typedCore().keepFigureOnPage(one, pageSize);
        if (parked !== one) {
          onFiguresChange(figuresRef.current.map((each, i) => (i === index ? parked : each)));
        }
        return;
      }
      const moved = typedCore().keepFigureOnPage(
        {
          ...one,
          x: Math.round((sheet.left + one.x * scale - slot.left) / scale),
          y: Math.round((sheet.top + one.y * scale - slot.top) / scale),
        },
        pageSize,
      );
      const there = textPagesRef.current[slot.index] ?? "";
      const landed = [...typedCore().inkPageFigures(there), moved];
      textPagesRef.current[slot.index] = typedCore().withInkPageFigures(there, landed);
      // Off this page, which also schedules the save that carries both pages.
      onFiguresChange(figuresRef.current.filter((_, i) => i !== index));
      pendingControlsRef.current = landed.length - 1;
      if (!goToPage(slot.index)) pendingControlsRef.current = null;
    },
    [
      figuresRef,
      goToPage,
      onFiguresChange,
      pageIndex,
      pageSize,
      pageSlotAt,
      pendingControlsRef,
      scale,
      sheetRef,
      textPagesRef,
    ],
  );
}

/**
 * A figure to the system clipboard: its picture as a PNG for any other app,
 * and the figure itself as text for a paste back into a note
 * (§figure-clipboard). The PNG is a promise so the write keeps the key
 * press's permission while the bytes are read; a clipboard that will not take
 * the picture still gets the text, which is all a note needs. True once the
 * clipboard holds the figure.
 */
export async function copyFigureToClipboard(
  noteId: string,
  figure: FigureGeometry,
  imageUrl: string | undefined,
): Promise<boolean> {
  const text = readyCore().figureClipText({ noteId, figure });
  if (typeof navigator === "undefined" || !navigator.clipboard) return false;
  if (imageUrl && typeof ClipboardItem !== "undefined") {
    // Read through an <img>, not fetch: the picture is a blob: URL, which the
    // page's img-src takes and its connect-src does not.
    const png = (async () => {
      const image = new Image();
      image.src = imageUrl;
      await image.decode();
      const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
      try {
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        return await canvas.convertToBlob({ type: "image/png" });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    })();
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "image/png": png,
        }),
      ]);
      return true;
    } catch {
      // see above: the text alone
    }
  }
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
}

/**
 * The editor over the figure whose controls are open, or nothing. Its edits
 * go through the same `onFiguresChange` as a drag on the surface.
 */
export function InkActiveFigureEditor({
  state,
  scale,
  pageSize,
  imageUrls,
  noteId,
  onDrop,
}: {
  state: ReturnType<typeof useInkFigures>;
  scale: number;
  pageSize: { width: number; height: number };
  imageUrls: ReadonlyMap<string, string>;
  /** The note that owns the figures' attachments, named on a copy. */
  noteId: string;
  /** A move of the figure ended (§useFigureDrop). */
  onDrop?: (index: number) => void;
}) {
  const { figures, figuresRef, figureControls, setFigureControls, onFiguresChange } = state;
  if (figureControls === null) return null;
  const figure = figures[figureControls];
  if (!figure) return null;
  return (
    <InkFigureEditor
      figure={figure}
      index={figureControls}
      count={figures.length}
      scale={scale}
      pageSize={pageSize}
      imageUrl={imageUrls.get(figure.path)}
      onChange={(next) => {
        onFiguresChange(
          figuresRef.current.map((one, i) => {
            if (i !== figureControls) return one;
            const { crop, ...box } = next;
            return crop ? { ...one, ...box, crop } : { path: one.path, ...box };
          }),
        );
      }}
      onReorder={(step) => {
        // The block's order is the paint order: moving the line moves the
        // picture, and the editor follows it to its new index.
        const next = typedCore().reorderFigures(figuresRef.current, figureControls, step);
        const moved = next.indexOf(figuresRef.current[figureControls]!);
        onFiguresChange(next);
        setFigureControls(moved);
      }}
      onRemove={() => {
        onFiguresChange(figuresRef.current.filter((_, i) => i !== figureControls));
        setFigureControls(null);
      }}
      onClose={() => setFigureControls(null)}
      onDrop={onDrop ? () => onDrop(figureControls) : undefined}
      onCopy={() => void copyFigureToClipboard(noteId, figure, imageUrls.get(figure.path))}
      onCut={() => {
        // Taken off the page only once the clipboard holds it: a cut whose copy
        // failed (no focus, no permission) would lose the figure.
        void copyFigureToClipboard(noteId, figure, imageUrls.get(figure.path)).then((copied) => {
          if (!copied) return;
          onFiguresChange(figuresRef.current.filter((one) => one !== figure));
          setFigureControls(null);
        });
      }}
    />
  );
}
