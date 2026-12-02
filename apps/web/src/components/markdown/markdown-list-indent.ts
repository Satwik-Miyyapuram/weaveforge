/**
 * Tab and Shift-Tab on list items: nest or un-nest the item under the caret by two spaces.
 * Outside a list the keys keep their usual meaning, so the command reports it did nothing.
 */
import { EditorSelection, type ChangeSpec, type StateCommand } from "@codemirror/state";

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const INDENT = "  ";

/** The line indented (or un-indented) by one step, or null when it is not a list item or cannot move. */
export function indentListLine(line: string, dedent: boolean): string | null {
  if (!LIST_ITEM.test(line)) return null;
  if (!dedent) return INDENT + line;
  const leading = line.match(/^ */)?.[0].length ?? 0;
  if (leading === 0) return null;
  return line.slice(Math.min(leading, INDENT.length));
}

/** Nests or un-nests every list item the selection touches. False when none is a list item. */
export function listIndentCommand(dedent: boolean): StateCommand {
  return ({ state, dispatch }) => {
    const changes: ChangeSpec[] = [];
    const seen = new Set<number>();
    for (const range of state.selection.ranges) {
      const first = state.doc.lineAt(range.from).number;
      const last = state.doc.lineAt(range.to).number;
      for (let n = first; n <= last; n++) {
        const line = state.doc.line(n);
        if (seen.has(line.from)) continue;
        seen.add(line.from);
        const next = indentListLine(line.text, dedent);
        if (next !== null) changes.push({ from: line.from, to: line.to, insert: next });
      }
    }
    if (changes.length === 0) return false;
    // The caret follows its own line, not the offset it had before the spaces went in.
    const head = state.changes(changes).mapPos(state.selection.main.head, 1);
    dispatch(
      state.update({
        changes,
        selection: EditorSelection.single(head),
        userEvent: "input.indent",
      }),
    );
    return true;
  };
}
