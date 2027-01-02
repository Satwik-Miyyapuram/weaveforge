"use client";

/**
 * Live Preview for the Markdown editor — off the cursor's lines, marks are hidden and tables and maths rendered by decorations only, so the file, cursor and undo history are those of the plain editor; a leading `---` frontmatter block stays raw.
 */

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { closingDollar, renderProseMarkdown } from "./markdown";
import { loadedMathRenderer, loadMathRenderer } from "./math-renderer";
import { sanitizeNoteHtml } from "./note-html";

export interface VisualRange { from: number; to: number; kind: "hide" | "line" | "mark" | "math" | "html"; cls?: string }

const KIND_ORDER: Record<VisualRange["kind"], number> = { line: 0, mark: 1, hide: 2, math: 2, html: 2 };

/** Nodes whose text is code, where `$` is never maths. */
const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "URL"]);

/** The line numbers the selection touches; their source stays raw. */
function activeLines(state: EditorState): Set<number> {
  const doc = state.doc;
  const active = new Set<number>();
  for (const range of state.selection.ranges) {
    for (let n = doc.lineAt(range.from).number; n <= doc.lineAt(range.to).number; n++) active.add(n);
  }
  return active;
}

/** Where a leading `---` frontmatter block ends, or 0 when there is none. */
function frontmatterEnd(state: EditorState): number {
  const doc = state.doc;
  if (doc.lines > 1 && doc.line(1).text === "---") {
    for (let n = 2; n <= doc.lines; n++) {
      const text = doc.line(n).text;
      if (text === "---" || text === "...") return doc.line(n).to;
    }
  }
  return 0;
}

function inCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) return true;
  }
  return false;
}

/**
 * The inline formulas in one line, by the preview's rules: `$…$` (pandoc's closing
 * rule, so `$5 and $10` stay prices), `\(…\)` and `$$…$$`. Exported for tests.
 */
export function inlineMathSpans(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith("http://", i) || text.startsWith("https://", i)) {
      // A URL's query string is not maths.
      const end = text.slice(i).search(/\s/);
      if (end === -1) break;
      i += end;
    } else if (text.startsWith("\\(", i) && /[\s([{]/.test(text[i - 1] ?? " ")) {
      const end = text.indexOf("\\)", i + 2);
      if (end > i + 2) {
        out.push({ from: i, to: end + 2 });
        i = end + 1;
      } else i++;
    } else if (text[i] === "\\") {
      i++;
    } else if (text.startsWith("$$", i)) {
      const end = text.indexOf("$$", i + 2);
      if (end > i + 2 && text.slice(i + 2, end).trim()) {
        out.push({ from: i, to: end + 2 });
        i = end + 1;
      } else i++;
    } else if (text[i] === "$" && !/\s/.test(text[i + 1] ?? " ")) {
      const end = closingDollar(text, i + 1);
      if (end !== -1) {
        out.push({ from: i, to: end + 1 });
        i = end;
      }
    }
  }
  return out;
}

const TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)(?:\s+[^<>]*?)?(\/?)>/y;
const VOID_TAGS = new Set(["br", "hr", "img", "wbr"]);

/**
 * The inline HTML in one line: a tag with its matching close (nested ones inside it)
 * or a void tag. Code spans and unclosed tags stay source. Exported for tests.
 */
export function inlineHtmlSpans(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const tagAt = (at: number) => {
    TAG.lastIndex = at;
    const m = TAG.exec(text);
    return m && { end: at + m[0].length, close: m[1] === "/", name: m[2]!.toLowerCase(), selfClose: m[3] === "/" };
  };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end === -1) break;
      i = end;
      continue;
    }
    const open = text[i] === "<" ? tagAt(i) : null;
    if (!open || open.close) continue;
    if (open.selfClose || VOID_TAGS.has(open.name)) {
      out.push({ from: i, to: open.end });
      i = open.end - 1;
      continue;
    }
    let depth = 1;
    for (let j = open.end; j < text.length; j++) {
      const tag = text[j] === "<" ? tagAt(j) : null;
      if (!tag || tag.name !== open.name || tag.selfClose) continue;
      depth += tag.close ? -1 : 1;
      if (depth === 0) {
        out.push({ from: i, to: tag.end });
        i = tag.end - 1;
        break;
      }
    }
  }
  return out;
}

/** A run of whole lines Live Preview shows rendered: a pipe table or a display formula. */
export interface VisualBlock { from: number; to: number }

/**
 * Pure: the tables and display formulas to render as blocks, skipping any the
 * selection touches (so the cursor reveals the source) and any in code. Exported for tests.
 */
export function visualBlocks(state: EditorState, fullParse = true): VisualBlock[] {
  const doc = state.doc;
  const active = activeLines(state);
  const skipTo = frontmatterEnd(state);
  const tree = fullParse ? (ensureSyntaxTree(state, doc.length, 200) ?? syntaxTree(state)) : syntaxTree(state);
  const touched = (from: number, to: number) => {
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) if (active.has(n)) return true;
    return false;
  };
  const out: VisualBlock[] = [];

  tree.iterate({
    enter(node) {
      // An HTML block renders like the preview; a comment (the file's bookkeeping) stays source.
      if (node.name !== "Table" && !(node.name === "HTMLBlock" && !doc.sliceString(node.from, node.from + 4).startsWith("<!--"))) return;
      const from = doc.lineAt(node.from).from;
      const to = doc.lineAt(node.to).to;
      if (from >= skipTo && !touched(from, to)) out.push({ from, to });
      return false;
    },
  });

  // The preview's rules: `$$…$$` alone on a line, or `$$` opening a block that a
  // line ending in `$$` closes, never across a blank line.
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const text = line.text.trim();
    if (!text.startsWith("$$") || line.from < skipTo || inCode(state, line.from + line.text.indexOf("$$"))) continue;
    let last = -1;
    if (/^\$\$((?:(?!\$\$)[\s\S])+)\$\$$/.test(text)) last = n;
    else if (text.indexOf("$$", 2) === -1) {
      for (let m = n + 1; m <= doc.lines; m++) {
        const body = doc.line(m).text.trim();
        if (!body) break;
        if (body.endsWith("$$")) {
          last = m;
          break;
        }
      }
    }
    if (last === -1) continue;
    const to = doc.line(last).to;
    if (!touched(line.from, to)) out.push({ from: line.from, to });
    n = last;
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Markdown source rendered as the preview renders it; maths fills in once KaTeX loads. */
class RenderedWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly block: boolean,
  ) {
    super();
  }

  override eq(other: RenderedWidget): boolean {
    return other.source === this.source && other.block === this.block;
  }

  toDOM(): HTMLElement {
    const el = document.createElement(this.block ? "div" : "span");
    el.className = this.block ? "markdown cm-mdv-block" : "cm-mdv-math";
    const paint = () => {
      const html = renderProseMarkdown(this.source, { sanitizeHtml: sanitizeNoteHtml });
      // An inline formula comes back as a paragraph; only its content belongs in the line.
      el.innerHTML = this.block ? html : html.trim().replace(/^<p>([\s\S]*)<\/p>$/, "$1");
    };
    paint();
    if (!loadedMathRenderer()) void loadMathRenderer().then(paint, () => undefined);
    return el;
  }

  // Clicks reach the editor, which puts the cursor there and so reveals the source.
  override ignoreEvent(): boolean {
    return false;
  }
}

interface VisualBlockState {
  blocks: VisualBlock[];
  decorations: DecorationSet;
}

function computeVisualBlockState(state: EditorState): VisualBlockState {
  const blocks = visualBlocks(state, false);
  const decorations = Decoration.set(
    blocks.map((b) =>
      Decoration.replace({ widget: new RenderedWidget(state.doc.sliceString(b.from, b.to), true), block: true }).range(
        b.from,
        b.to,
      ),
    ),
  );
  return { blocks, decorations };
}

/** Block widgets span lines, which only a state field may decorate. */
const visualBlockField = StateField.define<VisualBlockState>({
  create: computeVisualBlockState,
  update: (value, tr) =>
    tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      ? computeVisualBlockState(tr.state)
      : value,
  provide: (field) => EditorView.decorations.from(field, (v) => v.decorations),
});

/**
 * Pure: the decorations Live Preview puts on `state` within `ranges` (the editor's visible ranges), in
 * document order. Without `ranges` the whole document is parsed and decorated. Exported for tests.
 */
export function visualRanges(state: EditorState, ranges?: readonly { from: number; to: number }[]): VisualRange[] {
  const doc = state.doc;
  const active = activeLines(state);
  // Frontmatter is raw text, so nothing inside it gets a decoration.
  const skipTo = frontmatterEnd(state);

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
        // The parser reads `[[Note]]` as a link inside brackets: hide both pairs and an alias's `Note|`.
        if (doc.sliceString(node.from - 1, node.from) === "[" && doc.sliceString(node.to, node.to + 1) === "]") {
          const pipe = doc.sliceString(node.from + 1, node.to - 1).indexOf("|");
          hideOffLine(node.from - 1, node.from + 1 + (pipe < 0 ? 0 : pipe + 1));
          hideOffLine(node.to - 1, node.to + 1);
          return false;
        }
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

  // Inline HTML and formulas on lines off the cursor, outside code and outside rendered blocks;
  // a formula inside rendered HTML is already part of it. Reuse `visualBlockField` when present
  // (live editor) instead of re-scanning the entire document on every keystroke/selection move.
  const blocks = ranges
    ? (state.field(visualBlockField, false)?.blocks ?? visualBlocks(state, false))
    : visualBlocks(state, false);
  for (const { from, to } of ranges ?? [{ from: 0, to: doc.length }]) {
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
      const line = doc.line(n);
      if (active.has(n) || line.to <= skipTo || blocks.some((b) => b.from <= line.from && line.to <= b.to)) continue;
      const html = inlineHtmlSpans(line.text).filter((span) => !inCode(state, line.from + span.from));
      for (const span of html) out.push({ from: line.from + span.from, to: line.from + span.to, kind: "html" });
      for (const span of inlineMathSpans(line.text)) {
        if (inCode(state, line.from + span.from) || html.some((h) => h.from <= span.from && span.to <= h.to)) continue;
        out.push({ from: line.from + span.from, to: line.from + span.to, kind: "math" });
      }
    }
  }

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
  return [plugin, visualBlockField, EditorView.editorAttributes.of({ class: "cm-md-visual" })];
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
          : r.kind === "math" || r.kind === "html"
            ? Decoration.replace({ widget: new RenderedWidget(state.doc.sliceString(r.from, r.to), false) }).range(r.from, r.to)
            : Decoration.replace({}).range(r.from, r.to),
    ),
    true,
  );
}
