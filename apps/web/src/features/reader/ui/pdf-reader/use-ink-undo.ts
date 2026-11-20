"use client";

/**
 * Undo and redo for every local mark on a paper: strokes, highlights, notes,
 * pictures. Deletes ask no question, so Ctrl+Z is how a slip comes back.
 *
 * The stack lives in core (`ink-undo.ts`); this hook records each write and
 * replays the inverse through the same writes. A recreated mark keeps its id,
 * so pins and links to it survive an undo.
 */

import { useCallback, useRef, useState } from "react";
import type { NewReaderAnnotation, ReaderAnnotation } from "@weaveforge/core";
import type { InkUndoEntry, InkUndoPatch, InkUndoState } from "@weaveforge/wasm";

import type { AnnotationActions } from "./use-annotation-actions";
import { typedCore } from "@/lib/rust-core";

type StrokeWrites = Pick<AnnotationActions, "persistDraft" | "removeLocal" | "saveAnchor">;
type Writes = StrokeWrites & Partial<Pick<AnnotationActions, "updateLocal">>;

export interface InkUndo extends StrokeWrites, Pick<AnnotationActions, "updateLocal"> {
  canUndo: boolean;
  canRedo: boolean;
  /** Delete several marks as one undo step (a lasso delete). */
  removeMany: (ids: readonly string[]) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  /** Forget everything, e.g. when the paper changes. */
  reset: () => void;
}

/** The draft that recreates `ann` byte-for-byte, id included. */
function draftFromAnnotation(ann: ReaderAnnotation): NewReaderAnnotation {
  return {
    id: ann.id,
    type: ann.type,
    color: ann.color,
    ...(ann.text ? { text: ann.text } : {}),
    ...(ann.comment ? { comment: ann.comment } : {}),
    ...(ann.tags?.length ? { tags: ann.tags } : {}),
    anchor: ann.anchor,
    ...(ann.sortIndex ? { sortIndex: ann.sortIndex } : {}),
    pageIndex: ann.anchor.zoteroPosition?.pageIndex ?? 0,
  };
}

/** The current values of the fields `patch` sets, so undo can put them back. */
function patchBefore(ann: ReaderAnnotation, patch: InkUndoPatch): InkUndoPatch {
  const before: InkUndoPatch = {};
  for (const key of Object.keys(patch) as (keyof InkUndoPatch & keyof ReaderAnnotation)[]) {
    (before as Record<string, unknown>)[key] = ann[key];
  }
  return before;
}

/**
 * Wrap the reader's writes so stroke writes are recorded, and expose undo and
 * redo over the record.
 *
 * `annotations` is the reader's current list; it is read when a stroke is
 * removed (to snapshot it) and when an anchor step is replayed (to find the
 * row the step names). Both are read through a ref so the returned writes
 * keep their identity across renders — `usePagePointer` holds them in
 * callbacks that must not be recreated on every annotation change.
 */
export function useInkUndo(
  actions: Writes,
  annotations: readonly ReaderAnnotation[],
): InkUndo {
  // The stack is a ref so a step can pop it synchronously and then await the
  // write; the counter re-renders whoever shows the undo/redo buttons.
  const stack = useRef<InkUndoState>(typedCore().EMPTY_INK_UNDO);
  const [, bump] = useState(0);
  const setState = useCallback((update: (s: InkUndoState) => InkUndoState) => {
    stack.current = update(stack.current);
    bump((n) => n + 1);
  }, []);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  // Undo and redo are async; a second Ctrl+Z before the first lands waits
  // its turn (I18) rather than popping the wrong step or being dropped.
  const queue = useRef<Promise<void>>(Promise.resolve());

  const persistDraft = useCallback(
    async (draft: NewReaderAnnotation) => {
      const created = await actionsRef.current.persistDraft(draft);
      if (created) {
        setState((s) => typedCore().pushInkUndo(s, { kind: "create", annotation: created }));
      }
      return created;
    },
    [setState],
  );

  const removeLocal = useCallback(
    async (id: string) => {
      const ann = annotationsRef.current.find((a) => a.id === id);
      const removed = await actionsRef.current.removeLocal(id);
      // A failed delete was rolled back: there is nothing to undo.
      if (removed && ann) {
        setState((s) => typedCore().pushInkUndo(s, { kind: "remove", annotation: ann }));
      }
      return removed;
    },
    [setState],
  );

  const removeMany = useCallback(
    async (ids: readonly string[]) => {
      // All at once (I17): each write updates the list functionally, so they
      // do not step on each other, and a big lasso no longer waits per mark.
      const marks = ids
        .map((id) => annotationsRef.current.find((a) => a.id === id))
        .filter((a): a is ReaderAnnotation => Boolean(a));
      const landed = await Promise.all(marks.map((a) => actionsRef.current.removeLocal(a.id)));
      const removed = marks.filter((_, i) => landed[i]);
      if (removed.length > 0) {
        setState((s) => typedCore().pushInkUndo(s, { kind: "removeMany", annotations: removed }));
      }
    },
    [setState],
  );

  const saveAnchor = useCallback(
    async (ann: ReaderAnnotation, anchor: ReaderAnnotation["anchor"], comment?: string) => {
      const saved = await actionsRef.current.saveAnchor(ann, anchor, comment);
      // A failed move was rolled back: there is nothing to undo.
      if (!saved) return false;
      const after = { ...ann, anchor };
      setState((s) =>
        typedCore().refreshInkUndoAnnotation(
          typedCore().pushInkUndo(s, { kind: "anchor", id: ann.id, before: ann.anchor, after: anchor }),
          after,
        ),
      );
      return true;
    },
    [setState],
  );

  const updateLocal = useCallback(
    async (id: string, patch: InkUndoPatch) => {
      const ann = annotationsRef.current.find((a) => a.id === id);
      await actionsRef.current.updateLocal?.(id, patch);
      if (!ann) return;
      setState((s) =>
        typedCore().refreshInkUndoAnnotation(
          typedCore().pushInkUndo(s, { kind: "update", id, before: patchBefore(ann, patch), after: patch }),
          { ...ann, ...patch },
        ),
      );
    },
    [setState],
  );

  /** Apply one step's inverse (undo) or the step itself (redo) through the raw writes. */
  const apply = useCallback(async (entry: InkUndoEntry, direction: "undo" | "redo") => {
    const raw = actionsRef.current;
    const recreate = async (ann: ReaderAnnotation) => {
      const created = await raw.persistDraft(draftFromAnnotation(ann));
      // Same id unless the store refused it; then the stack follows the new one.
      if (created && created.id !== ann.id) setState((s) => typedCore().renameInkUndoId(s, ann.id, created.id));
    };
    const remove = (ann: ReaderAnnotation) => raw.removeLocal(ann.id);
    switch (entry.kind) {
      case "create":
        return direction === "undo" ? remove(entry.annotation as ReaderAnnotation) : recreate(entry.annotation as ReaderAnnotation);
      case "remove":
        return direction === "undo" ? recreate(entry.annotation as ReaderAnnotation) : remove(entry.annotation as ReaderAnnotation);
      case "removeMany":
        await Promise.all(
          (entry.annotations as ReaderAnnotation[]).map((ann) => (direction === "undo" ? recreate(ann) : remove(ann))),
        );
        return;
      case "anchor": {
        const target = annotationsRef.current.find((a) => a.id === entry.id);
        if (!target) return;
        const anchor = (direction === "undo" ? entry.before : entry.after) as ReaderAnnotation["anchor"];
        await raw.saveAnchor(target, anchor);
        setState((s) => typedCore().refreshInkUndoAnnotation(s, { ...target, anchor }));
        return;
      }
      case "update": {
        const target = annotationsRef.current.find((a) => a.id === entry.id);
        const patch = direction === "undo" ? entry.before : entry.after;
        await raw.updateLocal?.(entry.id, patch);
        if (target) setState((s) => typedCore().refreshInkUndoAnnotation(s, { ...target, ...patch }));
        return;
      }
    }
  }, [setState]);

  const step = useCallback(
    (direction: "undo" | "redo") => {
      const run = async () => {
        const taken =
          direction === "undo" ? typedCore().takeInkUndo(stack.current) : typedCore().takeInkRedo(stack.current);
        if (!taken) return;
        setState(() => taken.state);
        await apply(taken.entry, direction);
      };
      // A failed step must not stall the ones queued behind it.
      const next = queue.current.then(run);
      queue.current = next.catch(() => {});
      return next;
    },
    [apply, setState],
  );

  const reset = useCallback(() => setState(() => typedCore().EMPTY_INK_UNDO), [setState]);

  return {
    persistDraft,
    removeLocal,
    removeMany,
    saveAnchor,
    updateLocal,
    canUndo: stack.current.undo.length > 0,
    canRedo: stack.current.redo.length > 0,
    undo: useCallback(() => step("undo"), [step]),
    redo: useCallback(() => step("redo"), [step]),
    reset,
  };
}
