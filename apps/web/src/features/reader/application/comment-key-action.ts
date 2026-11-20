/**
 * What a key in the selection comment box does. Enter submits; Shift+Enter is a
 * newline (the textarea does that itself, so "newline" means "do not intercept").
 * Keys during IME composition are left alone, so a Japanese or Chinese commit
 * is not submitted half-typed.
 */
export type CommentKeyAction = "submit" | "newline" | "ignore";

export function commentKeyAction(event: {
  key: string;
  shiftKey: boolean;
  composing?: boolean;
}): CommentKeyAction {
  if (event.composing) return "ignore";
  if (event.key !== "Enter") return "ignore";
  return event.shiftKey ? "newline" : "submit";
}
