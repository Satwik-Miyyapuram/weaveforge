"use client";

/**
 * The freeform page's More menu: the ink bar's own MenuSections/MoreMenu
 * with the page's actions. The pen, eraser and the rest are the ink bar's.
 */

import type { InkMenuSection } from "@/features/ink";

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
