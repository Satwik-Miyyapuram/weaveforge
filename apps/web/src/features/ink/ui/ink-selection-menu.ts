/**
 * The tap menu on an ink page (OneNote's mini menu): the lasso's strokes and the
 * clipboard, in the app's one context menu.
 */

import type { MenuItem } from "@/components/menu";

export interface InkSelectionMenuActions {
  /** Strokes in the lasso. */
  count: number;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  /** Left out where a surface cannot duplicate. */
  onDuplicate?: () => void;
  onDelete: () => void;
}

export function inkSelectionMenuItems(a: InkSelectionMenuActions): MenuItem[] {
  const empty = a.count === 0;
  const items: MenuItem[] = [
    { id: "cut", label: "Cut", accelerator: "Ctrl+X", disabled: empty, onSelect: a.onCut },
    { id: "copy", label: "Copy", accelerator: "Ctrl+C", disabled: empty, onSelect: a.onCopy },
    { id: "paste", label: "Paste", accelerator: "Ctrl+V", onSelect: a.onPaste },
  ];
  if (a.onDuplicate) {
    items.push({ id: "duplicate", label: "Duplicate", disabled: empty, onSelect: a.onDuplicate });
  }
  items.push({ id: "delete", label: "Delete", accelerator: "Del", danger: true, disabled: empty, onSelect: a.onDelete });
  return items;
}
