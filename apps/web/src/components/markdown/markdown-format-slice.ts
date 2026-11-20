/**
 * The formatting action is given only the lines the selection touches, so a long note is not
 * copied across the wasm boundary on every keystroke. A fenced code block or a list is taken whole
 * so the action sees its context. The slice remembers where it starts so the edits and selection
 * ranges Rust returns can be moved back into the whole note.
 */
export interface Span {
  from: number;
  to: number;
}

export interface NoteEdit extends Span {
  insert: string;
}

export interface FormatSlice {
  text: string;
  /** Offset in the note where the slice begins. */
  start: number;
  /** The selection ranges, relative to the slice. */
  ranges: Span[];
  /** Moves an edit made in slice offsets into note offsets. */
  toNote: (edit: NoteEdit) => NoteEdit;
  /** Moves a selection range in slice offsets into note offsets. */
  rangeToNote: (range: Span) => Span;
}

interface Line {
  text: string;
  start: number;
}

interface Block {
  first: number;
  last: number;
}

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/;
const LIST_CONT = /^\s+\S/;
const BLANK = /^\s*$/;

export function sliceForFormat(doc: string, ranges: readonly Span[]): FormatSlice {
  const lines = splitLines(doc);
  const lowest = Math.min(...ranges.map((r) => r.from));
  const highest = Math.max(...ranges.map((r) => r.to));
  const blocks = fenceBlocks(lines);
  let first = lineIndex(lines, lowest);
  let last = lineIndex(lines, highest);
  for (const block of blocks) {
    if (first >= block.first && first <= block.last) first = block.first;
    if (last >= block.first && last <= block.last) last = block.last;
  }
  // A list stops at a fence: indented code would otherwise read as list continuation.
  const isList = (i: number) => !inBlock(blocks, i) && listy(lines[i]!.text);
  if (isList(first)) first = extendList(lines, isList, first, -1);
  if (isList(last)) last = extendList(lines, isList, last, 1);
  const start = lines[first]!.start;
  const end = lines[last]!.start + lines[last]!.text.length;
  return {
    text: doc.slice(start, end),
    start,
    ranges: ranges.map((r) => ({ from: r.from - start, to: r.to - start })),
    toNote: (edit) => ({ from: edit.from + start, to: edit.to + start, insert: edit.insert }),
    rangeToNote: (range) => ({ from: range.from + start, to: range.to + start }),
  };
}

function splitLines(doc: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const text of doc.split("\n")) {
    lines.push({ text, start });
    start += text.length + 1;
  }
  return lines;
}

/** Index of the line that contains `offset`. */
function lineIndex(lines: readonly Line[], offset: number): number {
  let index = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i]!.start <= offset) index = i;
  return index;
}

/** Fenced blocks as line ranges. An unclosed fence runs to the last line. */
function fenceBlocks(lines: readonly Line[]): Block[] {
  const blocks: Block[] = [];
  let open: { char: string; length: number; line: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (!open) {
      const match = FENCE_OPEN.exec(lines[i]!.text);
      if (match) open = { char: match[1]![0], length: match[1]!.length, line: i };
    } else {
      const match = FENCE_CLOSE.exec(lines[i]!.text);
      if (match && match[1]![0] === open.char && match[1]!.length >= open.length) {
        blocks.push({ first: open.line, last: i });
        open = null;
      }
    }
  }
  if (open) blocks.push({ first: open.line, last: lines.length - 1 });
  return blocks;
}

function inBlock(blocks: readonly Block[], index: number): boolean {
  return blocks.some((block) => index >= block.first && index <= block.last);
}

function listy(text: string): boolean {
  return LIST_ITEM.test(text) || LIST_CONT.test(text);
}

/** Moves by `step` (-1 up, 1 down) over list lines, and over a single blank line between list lines. */
function extendList(lines: readonly Line[], isList: (i: number) => boolean, index: number, step: 1 | -1): number {
  const inside = (i: number) => i >= 0 && i < lines.length;
  let i = index;
  for (;;) {
    if (inside(i + step) && isList(i + step)) i += step;
    else if (inside(i + 2 * step) && BLANK.test(lines[i + step]!.text) && isList(i + 2 * step)) i += 2 * step;
    else return i;
  }
}