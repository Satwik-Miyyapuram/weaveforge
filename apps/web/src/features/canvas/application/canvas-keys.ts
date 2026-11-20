/** The canvas toolbar's tools. */
export type CanvasMode = "type" | "pen" | "eraser" | "select";

export type CanvasKeyAction =
  | { kind: "delete" }
  | { kind: "undo" }
  | { kind: "redo" }
  | { kind: "nudge"; dx: number; dy: number }
  | { kind: "mode"; mode: CanvasMode }
  | { kind: "deselect" }
  | { kind: "selectAll" }
  | { kind: "fit" };

/** Tool letters, the same as the PDF reader's (V select, P pen, E eraser) plus T for type. */
const MODE_KEYS: Record<string, CanvasMode> = { v: "select", t: "type", p: "pen", e: "eraser" };

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * What a key does to the canvas. The canvas listens on the window, so it takes
 * keys only while the person can see it and is working inside it, and never
 * while they type in a card's text or a field (the toolbar's path and address
 * boxes included). Delete and Backspace remove the selection, Ctrl+Z undoes,
 * Ctrl+Shift+Z or Ctrl+Y redoes, and the arrows nudge the selection one page
 * pixel (ten with Shift). V, T, P and E pick a tool, Esc clears the selection,
 * Ctrl+A selects everything and Ctrl+0 fits the page to the view.
 */
export function canvasKeyAction(
  state: { screenActive: boolean; focusWithin: boolean; editing: boolean; textEntry: boolean },
  press: { key: string; ctrl: boolean; shift: boolean },
): CanvasKeyAction | null {
  if (!state.screenActive || !state.focusWithin || state.editing || state.textEntry) return null;
  if (press.ctrl) {
    const key = press.key.toLowerCase();
    if (key === "z") return { kind: press.shift ? "redo" : "undo" };
    if (key === "a") return { kind: "selectAll" };
    if (key === "0") return { kind: "fit" };
    return key === "y" ? { kind: "redo" } : null;
  }
  if (press.key === "Backspace" || press.key === "Delete") return { kind: "delete" };
  if (press.key === "Escape") return { kind: "deselect" };
  const mode = MODE_KEYS[press.key.toLowerCase()];
  if (mode) return { kind: "mode", mode };
  const arrow = ARROWS[press.key];
  if (!arrow) return null;
  const step = press.shift ? 10 : 1;
  return { kind: "nudge", dx: arrow[0] * step, dy: arrow[1] * step };
}

/**
 * Whether a press on the canvas moves focus to its pane, so the delete keys
 * reach it. A hidden canvas never takes focus, and a press inside a text field
 * keeps the field's focus.
 */
export function focusesOnPress(state: { screenActive: boolean; textEntry: boolean }): boolean {
  return state.screenActive && !state.textEntry;
}
