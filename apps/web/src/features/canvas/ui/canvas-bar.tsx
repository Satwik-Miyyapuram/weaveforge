"use client";

/**
 * The freeform page's More menu: the ink bar's own MenuSections/MoreMenu
 * with the page's actions. The pen, eraser and the rest are the ink bar's.
 */

import type { InkMenuSection } from "@/features/ink";

export interface CanvasMoreActions {
  onImport: () => void;
  onExport: () => void;
}

/** What the canvas puts in More: Excalidraw transfer (adding items lives solely in Insert). */
export function canvasMoreSections(actions: CanvasMoreActions): InkMenuSection[] {
  return [
    {
      label: "Excalidraw",
      items: [
        { label: "Import…", onSelect: actions.onImport },
        { label: "Export", onSelect: actions.onExport },
      ],
    },
  ];
}
