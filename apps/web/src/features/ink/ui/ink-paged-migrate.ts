/**
 * A flowing ink note moved back to paged: ink is kept at absolute places on
 * its sheet, not anchored to the text. Each sheet's strokes are where the
 * flowing note shows them today, stored as version 1 under the sheet's id;
 * the text is cut at the sheets' breaks, and the figure lines go on the first
 * page, one per image (the last one written; earlier builds repeated them).
 * The chunks are backed up first and read back after: when a stroke moved or
 * the save failed, the old bytes go back and the note stays flowing.
 */
import {
  decodeInkChunk,
  decodeInkFlowChunk,
  pageFromChunk,
  type InkChunkCodec,
  type InkNoteMeta,
} from "@weaveforge/core";

import { logToApp } from "@/lib/error-report/app-log";

import { availableInkChunkCodec, loadInkPages, type InkChunkStore } from "../application/parts-1";
import { sameStrokes } from "./ink-flowing-migrate";
import { loadFlowingNote, readOnlyInkChunks } from "./ink-flowing-note";
import { INK_FIGURE_LINE } from "./ink-sheet-underlay";

/** The figure lines of `text`, one per image path, each the last written. */
function lastFigureLines(text: string): string[] {
  const byPath = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const path = INK_FIGURE_LINE.exec(line.trim())?.[2];
    if (path === undefined) continue;
    byPath.delete(path);
    byPath.set(path, line.trim());
  }
  return [...byPath.values()];
}

/**
 * Move a flowing note to paged, returning its pages' text and meta; null when
 * it stays as it is: it is already paged, a chunk is unreadable, it does not
 * load as flowing, or the read-back moved a stroke. `backup` gets the old
 * chunks before anything is written; when it throws, nothing is. `commit`
 * saves the new body once the strokes check out; when it throws, the old
 * chunks go back too.
 */
export async function migrateFlowingToPaged(
  store: InkChunkStore,
  noteId: string,
  meta: InkNoteMeta,
  textPages: readonly string[],
  rowsOfLine: (line: string) => number,
  backup: (chunks: ReadonlyMap<string, Uint8Array>) => Promise<void>,
  commit: (meta: InkNoteMeta, textPages: string[]) => Promise<void>,
  codec: InkChunkCodec | undefined = availableInkChunkCodec(),
): Promise<{ meta: InkNoteMeta; textPages: string[] } | null> {
  if (textPages.length > 1) return null;
  const loaded = await loadInkPages(store, noteId, meta);
  if (loaded.some((page) => page.unreadable)) return null;
  const stored = loaded.filter((page) => page.chunk);
  let strokesBefore = 0;
  for (const page of stored) {
    try {
      strokesBefore += (await decodeInkFlowChunk(page.chunk!, codec)).page.strokes.length;
    } catch {
      return null; // Version 1: paged already, or mixed.
    }
  }
  if (stored.length === 0) return null;
  const flowing = await loadFlowingNote(readOnlyInkChunks(store), noteId, meta, textPages, rowsOfLine, codec);
  if (!flowing) return null;

  const count = flowing.pages.length;
  const texts = Array.from({ length: count }, (_, k) => flowing.layout.sheets[k] ?? "");
  const figures = lastFigureLines(textPages[0] ?? "");
  if (figures.length > 0) texts[0] = [texts[0] ?? "", ...figures].filter((part) => part.length > 0).join("\n");
  const next: InkNoteMeta = { ...meta, pages: count, pageOrder: flowing.pages.map((page) => page.chunkId) };

  const originals = new Map(stored.map((page) => [page.chunkId, page.chunk!] as const));
  try {
    await backup(originals);
  } catch (error) {
    logToApp({ level: "warn", source: "ink", message: `Kept ${noteId} flowing: backup failed`, detail: String(error) });
    return null;
  }
  const restore = async (why: string) => {
    for (const page of flowing.pages) {
      if (!originals.has(page.chunkId)) await store.remove(noteId, page.chunkId);
    }
    for (const [id, bytes] of originals) await store.write(noteId, id, bytes);
    logToApp({ level: "warn", source: "ink", message: `Kept ${noteId} flowing: ${why}` });
    return null;
  };
  try {
    for (const page of flowing.pages) {
      if (page.chunk) await store.write(noteId, page.chunkId, page.chunk);
      else if (originals.has(page.chunkId)) await store.remove(noteId, page.chunkId);
    }
    const back = await loadInkPages(store, noteId, next);
    let strokesAfter = 0;
    for (const [k, page] of flowing.pages.entries()) {
      const read = back[k];
      if (!read || read.unreadable || (read.chunk === null) !== (page.chunk === null)) {
        return await restore(`sheet ${k + 1} did not read back`);
      }
      if (!page.chunk) continue;
      const want = pageFromChunk(await decodeInkChunk(page.chunk, codec));
      const got = pageFromChunk(await decodeInkChunk(read.chunk!, codec));
      if (!sameStrokes(want, got)) return await restore(`ink on sheet ${k + 1} moved`);
      strokesAfter += got.strokes.length;
    }
    if (strokesAfter !== strokesBefore) return await restore(`${strokesBefore - strokesAfter} strokes were lost`);
    await commit(next, texts);
  } catch (error) {
    return await restore(`migration failed: ${String(error)}`);
  }
  return { meta: next, textPages: texts };
}
