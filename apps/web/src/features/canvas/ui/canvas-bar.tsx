"use client";

/**
 * The freeform page's pen controls and its More menu are the ink bar's own
 * pieces (InkQuickColours, NibRow, MenuSections/MoreMenu), so the canvas bar
 * looks and works like the notes bar. Only the widths, the stored colour and
 * the More actions are the page's own.
 */

import type { InkColour } from "@weaveforge/core";
import { PAPER_INK_SLOTS } from "@/features/ink/render/map-ink-colour";
import { InkQuickColours, NibRow, useQuickColours, type InkMenuSection } from "@/features/ink";
import { PEN_WIDTHS } from "../application/pen-colour";

/** The freeform page's pen widths, in screen pixels at 100 % zoom. */
export const CANVAS_PEN_WIDTHS = PEN_WIDTHS;

/** The ink slot a stored canonical (Paper) hex stands for, or null for any other colour. */
export function inkSlotOf(hex: string): InkColour | null {
  const lower = hex.toLowerCase();
  for (const slot of Object.keys(PAPER_INK_SLOTS) as InkColour[]) {
    if (PAPER_INK_SLOTS[slot] === lower) return slot;
  }
  return null;
}

export interface CanvasPenControlsProps {
  colour: string;
  onColour: (hex: string) => void;
  width: number;
  onWidth: (width: number) => void;
}

export function CanvasPenControls({ colour, onColour, width, onWidth }: CanvasPenControlsProps) {
  const [quick] = useQuickColours("pen");
  return (
    <>
      <InkQuickColours
        colours={quick}
        colour={inkSlotOf(colour)}
        onColour={(entry) => onColour(PAPER_INK_SLOTS[entry])}
      />
      <NibRow
        tool="pen"
        width={width}
        highlighterWidth={0}
        onWidth={onWidth}
        widths={CANVAS_PEN_WIDTHS}
        nibLabel={(w) => `Pen ${w} px`}
      />
    </>
  );
}

export interface CanvasMoreActions {
  onAddText: () => void;
  onAddGroup: () => void;
  onAddFile: () => void;
  onAddLink: () => void;
  onImport: () => void;
  onExport: () => void;
}

/** What the canvas puts in More: adding cards and moving drawings in and out. */
export function canvasMoreSections(actions: CanvasMoreActions): InkMenuSection[] {
  return [
    {
      label: "Add",
      items: [
        { label: "Text card", onSelect: actions.onAddText },
        { label: "Group", onSelect: actions.onAddGroup },
        { label: "Note or file…", onSelect: actions.onAddFile },
        { label: "Link…", onSelect: actions.onAddLink },
      ],
    },
    {
      label: "Excalidraw",
      items: [
        { label: "Import…", onSelect: actions.onImport },
        { label: "Export", onSelect: actions.onExport },
      ],
    },
  ];
}
