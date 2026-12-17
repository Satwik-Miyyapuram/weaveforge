import { useEffect, type RefObject } from "react";

/** Class on the reader's scroller while a text selection lies in it (reader.css paints every run then). */
export const SELECTING_TEXT_CLASS = "is-selecting-text";

type SelectionEnds = Pick<Selection, "isCollapsed" | "anchorNode" | "focusNode">;

/** Whether `sel` is a non-empty selection with either end inside `root`. */
export function selectionInside(sel: SelectionEnds | null, root: Node): boolean {
  if (!sel || sel.isCollapsed) return false;
  return (sel.anchorNode !== null && root.contains(sel.anchorNode)) || (sel.focusNode !== null && root.contains(sel.focusNode));
}

/**
 * Plain text-layer runs are not painted (reader.css): a page whose runs paint,
 * even in transparent ink, costs a page of GPU tiles. A selection must show its
 * swatch, so while one lies in the reader its scroller carries
 * SELECTING_TEXT_CLASS and every run paints again.
 */
export function useTextSelectionPaint(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onChange = () => {
      const root = ref.current;
      if (root) root.classList.toggle(SELECTING_TEXT_CLASS, selectionInside(document.getSelection(), root));
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [ref]);
}
