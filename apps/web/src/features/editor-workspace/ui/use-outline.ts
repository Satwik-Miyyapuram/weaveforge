"use client";

import { useCallback, useMemo, useRef } from "react";
import { outlineOf, type WorkspaceTreeNode } from "@weaveforge/wasm";

/**
 * `prev` when `next` lists the same headings, else `next`. Typing that leaves
 * the headings alone then keeps the explorer's sections as they were, instead
 * of re-walking every tree node per keystroke (0.9.6 N1).
 */
export function keepOutline(
  prev: readonly WorkspaceTreeNode[] | undefined,
  next: WorkspaceTreeNode[],
): WorkspaceTreeNode[] {
  if (!prev || prev.length !== next.length) return next;
  const same = next.every(
    (row, i) => row.key === prev[i]!.key && row.label === prev[i]!.label && row.headingLevel === prev[i]!.headingLevel,
  );
  return same ? (prev as WorkspaceTreeNode[]) : next;
}

/** The Outline section's rows for `body`, the text of the document on screen. */
export function useOutline(body: string) {
  const last = useRef<WorkspaceTreeNode[] | undefined>(undefined);
  // The Outline section: the headings of the document on screen, read from the
  // same parse Read mode renders. Collapsed by default, and empty for a
  // document with no headings. Tabs, not a second document: a heading row
  // scrolls the pane rather than opening anything.
  const outline = useMemo(() => {
    const next = outlineOf(body).map<WorkspaceTreeNode>((heading, index) => ({
      key: `outline:${index}:${heading.slug}`,
      kind: "folder",
      label: heading.text,
      // The slug is the id the Read view writes, so a click finds the heading
      // it names with no second parse and no offset table to keep in step.
      path: heading.slug,
      children: [],
      headingLevel: heading.level,
    }));
    last.current = keepOutline(last.current, next);
    return last.current;
  }, [body]);

  /** A heading row scrolls the pane it belongs to; nothing opens. */
  const jumpToHeading = useCallback((node: WorkspaceTreeNode) => {
    if (!node.path) return;
    document.getElementById(node.path)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);

  return { outline, jumpToHeading };
}
