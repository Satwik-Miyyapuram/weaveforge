import type { MenuItem } from "@/components/menu";

/** What a freeform page's right-click menu can ask the editor to do (I10). */
export type CanvasMenuCommand = "duplicate" | "delete" | "select-all" | "text" | "group" | "fit";

/**
 * The page's right-click menu, drawn by the app's shared context menu. With a
 * selection it acts on the selection; on empty page it adds at the pointer.
 */
export function canvasMenuItems(selection: number, run: (command: CanvasMenuCommand) => void): MenuItem[] {
  const selectAll: MenuItem = { id: "select-all", label: "Select all", onSelect: () => run("select-all") };
  const sep: MenuItem = { id: "sep", label: "", kind: "separator" };
  if (selection > 0) {
    return [
      { id: "duplicate", label: "Duplicate", onSelect: () => run("duplicate") },
      { id: "delete", label: "Delete", danger: true, onSelect: () => run("delete") },
      sep,
      selectAll,
    ];
  }
  return [
    { id: "text", label: "Add text here", onSelect: () => run("text") },
    { id: "group", label: "Add group here", onSelect: () => run("group") },
    sep,
    selectAll,
    { id: "fit", label: "Fit page", onSelect: () => run("fit") },
  ];
}
