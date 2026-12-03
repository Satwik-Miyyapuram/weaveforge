/**
 * A paged ink note moved to a flowing one (plan `ink-flowing-a4.md` §5 step
 * 7). The old pages are laid end to end, page k at k sheets down; each old
 * page's text gets blank lines before it until it starts its own sheet, so
 * every stroke keeps the place it had beside its text. The chunks are backed
 * up first, rewritten as version 2 under the same ids, and read back: when a
 * stroke moved, the old bytes go back and the note stays paged.
 */
import {
  INK_A4_HEIGHT,
  INK_PACK_TOLERANCE,
  decodeInkChunk,
  decodeInkFlowChunk,
  encodeInkFlowChunk,
  inkChunksFromSheets,
  inkNoteLayout,
  pageFromChunk,
  type InkChunkCodec,
  type InkNoteLayout,
  type InkNoteMeta,
  type InkPage,
} from "@weaveforge/core";

import { logToApp } from "@/lib/error-report/app-log";
import { typedCore } from "@/lib/rust-core";

import { availableInkChunkCodec, loadInkPages, type InkChunkStore } from "../application/parts-1";
import { loadFlowingNote, readOnlyInkChunks } from "./ink-flowing-note";
import { INK_UNDERLAY, pureInkPageText } from "./ink-sheet-underlay";

const ROW = INK_UNDERLAY.fontSize(1) * INK_UNDERLAY.lineHeight;
/** Blank lines tried before an old page is given up on: more than a sheet of rows. */
const MAX_PADDING = 200;

function layoutOf(raw: string, rowsOfLine: (line: string) => number): InkNoteLayout {
  const text = pureInkPageText(raw);
  return inkNoteLayout(
    text,
    text.split("\n").map(rowsOfLine),
    [],
    ROW,
    INK_A4_HEIGHT,
    INK_UNDERLAY.padY(1),
    INK_UNDERLAY.padX(1),
  );
}

/**
 * The old pages' text as one body, each non-empty page starting sheet k as it
 * did; null when one cannot be placed there.
 */
function flowingBody(textPages: readonly string[], rowsOfLine: (line: string) => number): string | null {
  let body = textPages[0] ?? "";
  for (let k = 1; k < textPages.length; k += 1) {
    const page = textPages[k] ?? "";
    if (pureInkPageText(page).length === 0) continue;
    // Leading blank lines are dropped, so text after an empty start has nowhere to go.
    if (pureInkPageText(body).length === 0) return null;
    const placed = layoutOf(body, rowsOfLine).blocks;
    const target = k * INK_A4_HEIGHT + INK_UNDERLAY.padY(1);
    let next: string | null = null;
    for (let blanks = 1; blanks <= MAX_PADDING && next === null; blanks += 1) {
      const candidate = `${body}${"\n".repeat(blanks + 1)}${page}`;
      const blocks = layoutOf(candidate, rowsOfLine).blocks;
      const top = blocks[placed.length]?.top;
      if (top === undefined || top > target + 0.5) return null;
      // The padding must not push the text already placed.
      if (placed.some((block, i) => blocks[i]?.top !== block.top)) return null;
      if (Math.abs(top - target) < 0.5) next = candidate;
    }
    if (next === null) return null;
    body = next;
  }
  return body;
}

function blankSheet(meta: InkNoteMeta): InkPage {
  return { width: 2100, height: INK_A4_HEIGHT, paper: meta.paper, background: 0, strokes: [], lines: [] };
}

/** Every old stroke has one new stroke within the pack tolerance of it. */
function sameStrokes(before: InkPage, after: InkPage): boolean {
  if (before.strokes.length !== after.strokes.length) return false;
  const used = new Set<number>();
  return before.strokes.every((stroke) => {
    const match = after.strokes.findIndex(
      (other, i) =>
        !used.has(i) &&
        other.points.length === stroke.points.length &&
        other.points.every((v, j) => Math.abs(v - stroke.points[j]!) <= INK_PACK_TOLERANCE),
    );
    if (match < 0) return false;
    used.add(match);
    return true;
  });
}

/**
 * Move a paged note to flowing, returning its one text page; null when it
 * stays as it is. It stays paged when a page has a background, a page past
 * the first has figures, a chunk is unreadable or already mixed, an old page
 * cannot start its own sheet, or the read-back moved a stroke (the old bytes
 * are then written back). `backup` gets the old chunks before anything is
 * written; when it throws, nothing is. `commit` saves the one-page body once
 * the strokes check out; when it throws, the old chunks go back too.
 */
export async function migrateToFlowingNote(
  store: InkChunkStore,
  noteId: string,
  meta: InkNoteMeta,
  textPages: readonly string[],
  rowsOfLine: (line: string) => number,
  backup: (chunks: ReadonlyMap<string, Uint8Array>) => Promise<void>,
  commit: (body: string) => Promise<void>,
  codec: InkChunkCodec | undefined = availableInkChunkCodec(),
): Promise<string[] | null> {
  const core = typedCore();
  if (textPages.some((text) => core.inkPageBackground(text))) return null;
  if (textPages.some((text, k) => k > 0 && core.inkPageFigures(text).length > 0)) return null;
  const loaded = await loadInkPages(store, noteId, meta);
  if (loaded.some((page) => page.unreadable)) return null;
  const stored = loaded.filter((page) => page.chunk);
  let flowing = 0;
  for (const page of stored) {
    try {
      await decodeInkFlowChunk(page.chunk!, codec);
      flowing += 1;
    } catch {
      // Version 1: to move.
    }
  }
  if (flowing > 0 || (stored.length === 0 && textPages.length <= 1)) return null;

  const body = flowingBody(textPages, rowsOfLine);
  if (body === null) return null;
  const old: InkPage[] = [];
  for (const page of loaded) {
    old.push(page.chunk ? pageFromChunk(await decodeInkChunk(page.chunk, codec)) : blankSheet(meta));
  }
  const layout = layoutOf(body, rowsOfLine);
  const chunks = inkChunksFromSheets(old, layout.blocks, layout.hashes, INK_A4_HEIGHT);

  const originals = new Map(stored.map((page) => [page.chunkId, page.chunk!] as const));
  try {
    await backup(originals);
  } catch (error) {
    logToApp({ level: "warn", source: "ink", message: `Kept ${noteId} paged: backup failed`, detail: String(error) });
    return null;
  }
  const restore = async (why: string) => {
    for (const [id, bytes] of originals) await store.write(noteId, id, bytes);
    logToApp({ level: "warn", source: "ink", message: `Kept ${noteId} paged: ${why}` });
    return null;
  };
  try {
    for (const [k, page] of loaded.entries()) {
      if (!page.chunk) continue;
      await store.write(noteId, page.chunkId, await encodeInkFlowChunk(chunks[k]!.page, chunks[k]!.section, codec));
    }
    const back = await loadFlowingNote(readOnlyInkChunks(store), noteId, meta, [body], rowsOfLine, codec);
    if (!back) return await restore("the flowing note did not load");
    for (const [k, sheet] of back.pages.entries()) {
      const after = sheet.chunk ? pageFromChunk(await decodeInkChunk(sheet.chunk, codec)) : blankSheet(meta);
      if (!sameStrokes(old[k] ?? blankSheet(meta), after)) return await restore(`ink on sheet ${k + 1} moved`);
    }
    for (let k = back.pages.length; k < old.length; k += 1) {
      if (old[k]!.strokes.length > 0) return await restore(`sheet ${k + 1} was lost`);
    }
    await commit(body);
  } catch (error) {
    return await restore(`migration failed: ${String(error)}`);
  }
  return [body];
}
