"use client";

import { errorMessage } from "@weaveforge/core";
import { useCallback, useRef, useState } from "react";
import type { NewReaderAnnotation, ReaderAnnotation } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import {
  annotationPinKey,
  applyAnnotationPatch,
  optimisticAnnotationFromDraft,
} from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import type { PdfReaderProps } from "./types";

type ChangeAnnotations = NonNullable<PdfReaderProps["onAnnotationsChange"]>;

export interface AnnotationActionsDeps {
  paperId: string | undefined;
  onAnnotationsChange: PdfReaderProps["onAnnotationsChange"];
  onActivity: PdfReaderProps["onActivity"];
  /** Record a pin locally once it is written; see `useAnnotationContext`. */
  applyPin: (annotationKey: string, sectionId: string | null, paperId: string) => void;
  setSelectedAnnId: (update: string | null | ((prev: string | null) => string | null)) => void;
  /** Drop the pending text selection once a draft is on its way. */
  clearPendingCreate: () => void;
}

export interface AnnotationActions {
  /** The last write that failed, for the banner. Null while nothing is wrong. */
  annError: string | null;
  setAnnError: (message: string | null) => void;
  /** A create is in flight; the create bar disables itself on it. */
  createBusy: boolean;
  /** Returns the persisted annotation, or null when the write failed. */
  persistDraft: (draft: NewReaderAnnotation) => Promise<ReaderAnnotation | null>;
  /** Resolves false when the edit was not saved (and was rolled back). */
  updateLocal: (
    id: string,
    patch: { comment?: string; tags?: string[]; color?: string; text?: string },
  ) => Promise<boolean>;
  /**
   * Delete now, no question asked; Ctrl+Z brings it back (`use-ink-undo.ts`).
   * Resolves false when nothing was deleted, so undo records only real deletes.
   */
  removeLocal: (id: string) => Promise<boolean>;
  pinLocal: (ann: ReaderAnnotation, sectionId: string | null) => Promise<void>;
  /**
   * Move a mark; `comment`, when given, is written in the same request.
   * Resolves false when the move was not saved (and was rolled back).
   */
  saveAnchor: (
    ann: ReaderAnnotation,
    anchor: ReaderAnnotation["anchor"],
    comment?: string,
  ) => Promise<boolean>;
}

/**
 * Every write the reader makes to an annotation.
 *
 * All of them follow one rule: paint the change, then persist it, then
 * reconcile. A write is a network round-trip, and waiting for it left the
 * reader looking dead for hundreds of milliseconds after a click. Each write
 * therefore also owns its rollback, which is why they are kept together rather
 * than beside the drawing code that calls them.
 */
export function useAnnotationActions({
  paperId,
  onAnnotationsChange,
  onActivity,
  applyPin,
  setSelectedAnnId,
  clearPendingCreate,
}: AnnotationActionsDeps): AnnotationActions {
  const [annError, setAnnError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  // Monotonic mutation token per annotation ID so an older failed/slow edit
  // never overwrites or rolls back a newer edit on the same annotation.
  const editVersionRef = useRef(new Map<string, number>());
  const bumpVersion = useCallback((id: string) => {
    const next = (editVersionRef.current.get(id) ?? 0) + 1;
    editVersionRef.current.set(id, next);
    return next;
  }, []);

  const persistDraft = useCallback(
    async (draft: NewReaderAnnotation): Promise<ReaderAnnotation | null> => {
      if (!paperId || !onAnnotationsChange) return null;
      const change: ChangeAnnotations = onAnnotationsChange;

      const tempId = `${readyCore().readerAnnotationConsts().pendingPrefix}${
        globalThis.crypto?.randomUUID?.() ?? String(Date.now())
      }`;
      const optimistic = optimisticAnnotationFromDraft(draft, tempId, new Date().toISOString());
      change((prev) => [...prev, optimistic]);
      // Nothing is selected on create: a fresh mark framed in a dashed box read as stuck.
      clearPendingCreate();
      setAnnError(null);
      window.getSelection()?.removeAllRanges();

      setCreateBusy(true);
      try {
        const created = await getContainer().papers.createReaderAnnotation(paperId, draft);
        change((prev) => prev.map((a) => (a.id === tempId ? created : a)));
        setSelectedAnnId((prev) => (prev === tempId ? created.id : prev));
        onActivity?.("annotate", `Created ${created.type}`);
        return created;
      } catch (err) {
        // Roll the optimistic one back — leaving it would show a highlight that
        // vanishes on the next reload with no explanation.
        change((prev) => prev.filter((a) => a.id !== tempId));
        setSelectedAnnId((prev) => (prev === tempId ? null : prev));
        setAnnError(errorMessage(err, "Could not save the annotation."));
        return null;
      } finally {
        setCreateBusy(false);
      }
    },
    [paperId, onAnnotationsChange, onActivity, setSelectedAnnId, clearPendingCreate],
  );

  const updateLocal = useCallback(
    async (id: string, patch: { comment?: string; tags?: string[]; color?: string; text?: string }) => {
      if (!onAnnotationsChange) return false;
      const change: ChangeAnnotations = onAnnotationsChange;
      const version = bumpVersion(id);
      // A colour change repaints the highlight, so waiting for the write shows a
      // swatch that stays wrong until the network answers. Apply, then reconcile.
      let previous: ReaderAnnotation | undefined;
      change((prev) =>
        prev.map((a) => {
          if (a.id !== id) return a;
          previous ??= a;
          return applyAnnotationPatch(a, patch);
        }),
      );
      setAnnError(null);
      try {
        const updated = await getContainer().papers.updateReaderAnnotation(id, patch);
        if (editVersionRef.current.get(id) === version) {
          change((prev) => prev.map((a) => (a.id === id ? updated : a)));
        }
        onActivity?.("annotate", "Updated annotation");
        return true;
      } catch (err) {
        if (previous && editVersionRef.current.get(id) === version) {
          const restore = previous;
          change((prev) => prev.map((a) => (a.id === id ? restore : a)));
        }
        setAnnError(errorMessage(err, "Could not update the annotation."));
        return false;
      }
    },
    [onAnnotationsChange, onActivity, bumpVersion],
  );

  /** Delete a local annotation. No dialog: undo is the safety net. */
  const removeLocal = useCallback(
    async (id: string): Promise<boolean> => {
      if (!onAnnotationsChange) return false;
      const change: ChangeAnnotations = onAnnotationsChange;
      const version = bumpVersion(id);
      let removed: ReaderAnnotation | undefined;
      change((prev) => {
        removed ??= prev.find((a) => a.id === id);
        return prev.filter((a) => a.id !== id);
      });
      // Functional, so this callback does not change with every selection.
      setSelectedAnnId((prev) => (prev === id ? null : prev));
      setAnnError(null);
      try {
        await getContainer().papers.removeReaderAnnotation(id);
        onActivity?.("annotate", "Deleted annotation");
        return true;
      } catch (err) {
        if (removed && editVersionRef.current.get(id) === version) {
          const restore = removed;
          change((prev) => (prev.some((a) => a.id === restore.id) ? prev : [...prev, restore]));
        }
        setAnnError(errorMessage(err, "Could not delete the annotation."));
        return false;
      }
    },
    [onAnnotationsChange, onActivity, setSelectedAnnId, bumpVersion],
  );

  const pinLocal = useCallback(
    async (ann: ReaderAnnotation, sectionId: string | null) => {
      if (!paperId) return;
      const key = annotationPinKey(ann.id, ann.zoteroKey);
      try {
        await getContainer().papers.setAnnotationPin(paperId, key, sectionId);
        applyPin(key, sectionId, paperId);
        setAnnError(null);
      } catch (err) {
        setAnnError(errorMessage(err, "Could not pin the annotation."));
      }
    },
    [paperId, applyPin],
  );

  const saveAnchor = useCallback(
    async (ann: ReaderAnnotation, anchor: ReaderAnnotation["anchor"], comment?: string): Promise<boolean> => {
      if (!onAnnotationsChange) return false;
      const change: ChangeAnnotations = onAnnotationsChange;
      // A comment that moves with the anchor (a picture's crop) goes in the same
      // write: two writes would each reconcile with the row they got back, and
      // whichever answered last would undo the other on screen.
      const before = { anchor: ann.anchor, comment: ann.comment };
      const patch = comment === undefined ? { anchor } : { anchor, comment };
      change((prev) => prev.map((a) => (a.id === ann.id ? applyAnnotationPatch({ ...a, anchor }, patch) : a)));
      setAnnError(null);
      try {
        const updated = await getContainer().papers.updateReaderAnnotation(ann.id, patch);
        change((prev) => prev.map((a) => (a.id === ann.id ? updated : a)));
        return true;
      } catch (err) {
        const restore = comment === undefined ? { anchor: before.anchor } : before;
        change((prev) => prev.map((a) => (a.id === ann.id ? { ...a, ...restore } : a)));
        setAnnError(errorMessage(err, "Could not move the annotation."));
        return false;
      }
    },
    [onAnnotationsChange],
  );

  return {
    annError,
    setAnnError,
    createBusy,
    persistDraft,
    updateLocal,
    removeLocal,
    pinLocal,
    saveAnchor,
  };
}
