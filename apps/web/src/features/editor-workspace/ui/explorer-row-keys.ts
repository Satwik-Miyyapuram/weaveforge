import type { KeyboardEvent, MutableRefObject } from "react";
import type { VisibleRow, WorkspaceTreeNode } from "@weaveforge/wasm";
import { nextTypeAheadBuffer, typeAheadTarget } from "../application/explorer-panel-state";

/** One row plus the position it sits at in the panel's single flat list. */
export interface PaintedRow extends VisibleRow {
  index: number;
}

/** What the explorer's row keys read and call. */
export interface ExplorerRowKeys {
  flat: readonly PaintedRow[];
  expanded: ReadonlySet<string>;
  typeAhead: MutableRefObject<{ buffer: string; at: number }>;
  focusRow: (key: string) => void;
  setOpen: (key: string) => void;
  activate: (node: WorkspaceTreeNode) => void;
  /** Starts renaming the row when it can be renamed; false when it cannot. */
  startRename: (node: WorkspaceTreeNode) => boolean;
}

/** A key on an explorer row: arrows, Home/End, Enter/Space, type-ahead and F2. */
export function onExplorerRowKey(
  event: KeyboardEvent,
  row: PaintedRow,
  { flat, expanded, typeAhead, focusRow, setOpen, activate, startRename }: ExplorerRowKeys,
): void {
  const { node } = row;
  const step = (delta: number) => {
    const next = flat[row.index + delta];
    if (!next) return;
    event.preventDefault();
    focusRow(next.node.key);
  };

  if (event.key === "ArrowDown") return step(1);
  if (event.key === "ArrowUp") return step(-1);
  if (event.key === "Home") {
    event.preventDefault();
    if (flat[0]) focusRow(flat[0].node.key);
    return;
  }
  if (event.key === "End") {
    event.preventDefault();
    const last = flat[flat.length - 1];
    if (last) focusRow(last.node.key);
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    if (node.children.length === 0) return;
    // Right on an open row moves into it, which is what makes a keyboard walk
    // down a deep tree feel like one gesture rather than open-then-descend.
    if (expanded.has(node.key)) step(1);
    else setOpen(node.key);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (node.children.length > 0 && expanded.has(node.key)) {
      setOpen(node.key);
      return;
    }
    // Otherwise climb: the nearest row above with a smaller indent.
    const depth = row.depth;
    for (let i = row.index - 1; i >= 0; i--) {
      if (flat[i]!.depth < depth) {
        focusRow(flat[i]!.node.key);
        return;
      }
    }
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    activate(node);
    return;
  }
  // Type-ahead: letters jump to the next row whose name starts with them.
  // Only keys aimed at the row itself, never at a rename box inside it.
  if (
    event.key.length === 1 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    event.target === event.currentTarget
  ) {
    const now = Date.now();
    typeAhead.current = {
      buffer: nextTypeAheadBuffer(typeAhead.current.buffer, typeAhead.current.at, now, event.key.toLowerCase()),
      at: now,
    };
    const index = typeAheadTarget(
      flat.map((item) => item.node.label),
      row.index,
      typeAhead.current.buffer,
    );
    if (index !== null) {
      event.preventDefault();
      focusRow(flat[index]!.node.key);
    }
    return;
  }
  if (event.key === "F2" && startRename(node)) event.preventDefault();
}
