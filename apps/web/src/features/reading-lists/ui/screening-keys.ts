import type { ScreeningDecision, ScreeningState } from "@weaveforge/core";

export type ScreeningKeyAction =
  | { type: "decide"; state: ScreeningState }
  | { type: "move"; index: number };

export interface ScreeningKeyInput {
  key: string;
  /** Index of the focused row, or -1 when none is focused yet. */
  focused: number;
  count: number;
  /** Ctrl, Meta or Alt held: a browser or OS shortcut, not a screening key. */
  modifier?: boolean;
  /** Focus is in a text field: the key is typed text, not a command. */
  typing?: boolean;
}

const DECISION_KEYS: Readonly<Record<string, ScreeningState>> = {
  i: "included",
  e: "excluded",
  m: "unsure",
};

/**
 * What a key press does on the screening list. Pure: the panel reads the
 * event and the focus, then acts on the answer. Null means "not ours".
 */
export function screeningKeyAction(input: ScreeningKeyInput): ScreeningKeyAction | null {
  if (input.count <= 0 || input.modifier || input.typing) return null;
  const state = DECISION_KEYS[input.key.toLowerCase()];
  if (state && input.focused >= 0) return { type: "decide", state };
  if (input.key === "ArrowDown") {
    return { type: "move", index: Math.min(input.focused + 1, input.count - 1) };
  }
  if (input.key === "ArrowUp") {
    return { type: "move", index: Math.max(input.focused - 1, 0) };
  }
  return null;
}

/** True when a key press belongs to a text field, so screening keys must stay out. */
export function isTypingTarget(target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * The decisions with `decision` in place of the same reviewer's answer to the
 * same item at the same stage. Other rows are kept as they were.
 */
export function applyDecision(
  decisions: readonly ScreeningDecision[],
  decision: ScreeningDecision,
): ScreeningDecision[] {
  const kept = decisions.filter(
    (d) =>
      !(d.itemId === decision.itemId && d.reviewerId === decision.reviewerId && d.stage === decision.stage),
  );
  return [...kept, decision];
}
