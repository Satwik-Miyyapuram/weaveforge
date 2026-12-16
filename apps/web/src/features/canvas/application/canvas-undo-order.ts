/**
 * One order for the canvas page's two undo logs: the cards' history and the
 * ink page's. Each log keeps its own steps; this keeps which kind each step
 * was, newest last, so the bar's Undo and Redo and the keys take the newest
 * step whichever log holds it. It follows each log's step counts, the way
 * the ink page history follows the worker's stroke count.
 */

export type StepKind = "card" | "ink";
export type UndoOrder = { undo: readonly StepKind[]; redo: readonly StepKind[] };

export const emptyUndoOrder = (): UndoOrder => ({ undo: [], redo: [] });

const count = (steps: readonly StepKind[], kind: StepKind) => steps.filter((step) => step === kind).length;

/** `steps` without the newest `n` of `kind`. */
function dropNewest(steps: readonly StepKind[], kind: StepKind, n: number): StepKind[] {
  const out = [...steps];
  for (let i = out.length - 1; i >= 0 && n > 0; i--) {
    if (out[i] === kind) {
      out.splice(i, 1);
      n--;
    }
  }
  return out;
}

/**
 * The order after `kind`'s log reports `undo` and `redo` steps. A step that
 * left one side for the other was undone or redone and moves across on top;
 * new undo steps go on top; lost steps leave from the top. A log at its cap
 * records without growing, so its new step is not seen; the order then lags
 * by one step of that kind, far down at the cap.
 */
export function syncSteps(order: UndoOrder, kind: StepKind, undo: number, redo: number): UndoOrder {
  let u = count(order.undo, kind);
  let r = count(order.redo, kind);
  if (u === undo && r === redo) return order;
  let next = { undo: [...order.undo], redo: [...order.redo] };
  while (u > undo && r < redo) {
    next = { undo: dropNewest(next.undo, kind, 1), redo: [...next.redo, kind] };
    u--;
    r++;
  }
  while (u < undo && r > redo) {
    next = { undo: [...next.undo, kind], redo: dropNewest(next.redo, kind, 1) };
    u++;
    r--;
  }
  if (u > undo) next.undo = dropNewest(next.undo, kind, u - undo);
  for (; u < undo; u++) next.undo.push(kind);
  if (r > redo) next.redo = dropNewest(next.redo, kind, r - redo);
  for (; r < redo; r++) next.redo.push(kind);
  return next;
}

/** Which log takes the next undo or redo: the newest step's, or the one that has a step at all. */
export function takeStep(order: UndoOrder, direction: "undo" | "redo", can: Record<StepKind, boolean>): StepKind | null {
  const top = order[direction].at(-1);
  if (top && can[top]) return top;
  return can.card ? "card" : can.ink ? "ink" : null;
}
