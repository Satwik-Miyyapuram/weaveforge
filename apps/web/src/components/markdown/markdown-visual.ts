"use client";

/**
 * Live Preview for the Markdown editor — marks are hidden off the cursor's lines by decorations only, so the file, cursor and undo history are those of the plain editor; a leading `---` frontmatter block stays raw.
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export interface VisualRange { from: number; to: number; kind: "hide" | "line" | "mark"; cls?: string }

const KIND_ORDER: Record<VisualRange["kind"], number> = { line: 0, mark: 1, hide: 2 };

/**
 * Pure: the decorations Live Preview puts on `state` within `ranges` (the editor's visible ranges), in
 * document order. Without `ranges` the whole document is parsed and decorated. Exported for tests.
 */
export function visualRanges(state: EditorState, ranges?: readonly { from: number; to: number }[]): VisualRange[] {
  const doc = state.doc;
  const active = new Set<number>();
  for (const range of state.selection.ranges) {
    for (let n = doc.lineAt(range.from).number; n <= doc.lineAt(range.to).number; n++) active.add(n);
  }

  // Frontmatter is raw text, so nothing inside it gets a decoration.
  let skipTo = 0;
  if (doc.lines > 1 && doc.line(1).text === "---") {
    for (let n = 2; n <= doc.lines; n++) {
      const text = doc.line(n).text;
      if (text === "---" || text === "...") {
        skipTo = doc.line(n).to;
        break;
      }
    }
  }

  // The editor parses what it shows and redraws when the tree grows, so only a whole-document call parses here.
  if (!ranges) ensureSyntaxTree(state, doc.length, 5000);
  const out: VisualRange[] = [];
  const hideOffLine = (from: number, to: number) => {
    if (!active.has(doc.lineAt(from).number)) out.push({ from, to, kind: "hide" });
  };

  const tree = syntaxTree(state);
  for (const { from, to } of ranges ?? [{ from: 0, to: doc.length }]) tree.iterate({
    from,
    to,
    enter(node) {
      if (node.to <= skipTo) return false;
      const name = node.name;
      const parent = node.node.parent?.name;
      const line = doc.lineAt(node.from);

      if (/^ATXHeading[1-6]$/.test(name)) {
        out.push({ from: line.from, to: line.from, kind: "line", cls: `cm-mdv-h${name.slice(-1)}` });
      } else if (name === "StrongEmphasis") {
        out.push({ from: node.from, to: node.to, kind: "mark", cls: "cm-mdv-strong" });
      } else if (name === "Emphasis") {
        out.push({ from: node.from, to: node.to, kind: "mark", cls: "cm-mdv-em" });
      } else if (name === "InlineCode") {
        out.push({ from: node.from, to: node.to, kind: "mark", cls: "cm-mdv-code" });
      } else if (name === "Link") {
        out.push({ from: node.from, to: node.to, kind: "mark", cls: "cm-mdv-link" });
      } else if (name === "HeaderMark" && parent?.startsWith("ATXHeading")) {
        // Also hide the space after the `#`s so the heading text starts flush.
        const to = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
        hideOffLine(node.from, to);
      } else if (name === "EmphasisMark") {
        hideOffLine(node.from, node.to);
      } else if (name === "CodeMark" && parent === "InlineCode") {
        hideOffLine(node.from, node.to);
      } else if ((name === "LinkMark" || name === "URL") && parent === "Link") {
        hideOffLine(node.from, node.to);
      }
    },
  });

  // A node across two ranges is entered from each.
  const seen = new Set<string>();
  return out
    .filter((r) => r.kind !== "hide" || r.to > r.from)
    .filter((r) => {
      const key = `${r.kind}:${r.from}:${r.to}:${r.cls ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.from - b.from || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/** Live Preview for the Markdown editor. */
export function markdownVisual(): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = visualDecorations(view.state, view.visibleRanges);
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = visualDecorations(update.state, update.view.visibleRanges);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [plugin, EditorView.editorAttributes.of({ class: "cm-md-visual" })];
}

/** The decoration set for `state`. Exported for tests. */
export function visualDecorations(state: EditorState, ranges?: readonly { from: number; to: number }[]): DecorationSet {
  // `Decoration.set(…, true)` sorts by position and side, which line, mark and
  // replace decorations starting at one spot need.
  return Decoration.set(
    visualRanges(state, ranges).map((r) =>
      r.kind === "line"
        ? Decoration.line({ class: r.cls }).range(r.from)
        : r.kind === "mark"
          ? Decoration.mark({ class: r.cls }).range(r.from, r.to)
          : Decoration.replace({}).range(r.from, r.to),
    ),
    true,
  );
}
