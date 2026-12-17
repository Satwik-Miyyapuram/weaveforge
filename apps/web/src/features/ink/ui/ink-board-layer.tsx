/**
 * The canvas board's layer over the ink (cards, edges, images).
 *
 * It lies over the canvas but lets the pen through: only the select tool
 * (its cards take the pointer) and the Text tool (the whole layer does, to
 * drag out a box) reach what is drawn in it.
 */
import type { ReactNode } from "react";

/** What the board's owner is told about the host, to draw its layer. */
export interface InkBoardView {
  /** CSS pixels per ink unit, as the sheet draws. */
  scale: number;
  /** The select tool is in hand: cards may be clicked, typed into and moved. */
  pointer: boolean;
  /** The Text tool is in hand: a drag on the board makes a box. */
  boxTool: boolean;
  /** Puts the Text tool down again, once its box is made. */
  leaveBoxTool: () => void;
}

export function InkBoardLayer({ view, children }: { view: InkBoardView; children?: ReactNode }) {
  const className = `ink-board-layer${view.pointer ? " is-pointer" : ""}${view.boxTool ? " is-box-tool" : ""}`;
  return (
    <div className={className} data-ink-board>
      {children}
    </div>
  );
}

/** The scroll that puts the middle of the board in the middle of the pane. */
export function boardCentre(pane: {
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
}): { left: number; top: number } {
  return {
    left: Math.max(0, (pane.scrollWidth - pane.clientWidth) / 2),
    top: Math.max(0, (pane.scrollHeight - pane.clientHeight) / 2),
  };
}
