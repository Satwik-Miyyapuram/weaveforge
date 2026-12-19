/**
 * A flowing note between its chunk store and the sheets the host draws on
 * (plan `ink-flowing-a4.md` §3.4). Each sheet is stored as one version 2
 * chunk, its strokes anchored to the text's blocks; on load they go back to
 * where those blocks are now. The host keeps version 1 bytes for each sheet,
 * as it does for a paged note, and saves through `flowingSheetChunk`.
 */
import {
  INK_A4_HEIGHT,
  decodeInkChunk,
  decodeInkFlowChunk,
  encodeInkChunk,
  encodeInkFlowChunk,
  inkChunksFromSheets,
  inkNoteLayout,
  inkSheetsFromChunks,
  pageFromChunk,
  type InkChunkCodec,
  type InkNoteLayout,
  type InkNoteMeta,
  type InkStoredSheet,
} from "@weaveforge/core";

import { typedCore } from "@/lib/rust-core";

import { splitSheets } from "../application/ink-flowing-surface";
import { availableInkChunkCodec, loadInkPages, type InkChunkStore, type InkStoredPage } from "../application/parts-1";
import { INK_UNDERLAY, pureInkPageText } from "./ink-sheet-underlay";

export interface FlowingNote {
  /** One per sheet, with version 1 bytes as the canvas reads them. */
  pages: InkStoredPage[];
  layout: InkNoteLayout;
}

const ROW = INK_UNDERLAY.fontSize(1) * INK_UNDERLAY.lineHeight;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** Two sheets' chunks hold the same bytes; null is a sheet with no ink. */
export function sameChunk(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a === b || (a !== null && b !== null && sameBytes(a, b));
}

/**
 * Load a note as flowing sheets, or null when it stays paged: its text has
 * page markers or a page background, or a chunk is unreadable or version 1.
 * `rowsOfLine` is the rows a source line wraps to. Chunks whose ink moved to
 * another sheet are stored again, so no stroke is ever in two chunks.
 */
export async function loadFlowingNote(
  store: InkChunkStore,
  noteId: string,
  meta: InkNoteMeta,
  textPages: readonly string[],
  rowsOfLine: (line: string) => number,
  codec: InkChunkCodec | undefined = availableInkChunkCodec(),
): Promise<FlowingNote | null> {
  if (textPages.length > 1) return null;
  const raw = textPages[0] ?? "";
  if (typedCore().inkPageBackground(raw)) return null;
  const loaded = await loadInkPages(store, noteId, meta);
  if (loaded.some((page) => page.unreadable)) return null;
  const stored: InkStoredSheet[] = [];
  for (const page of loaded) {
    if (!page.chunk) continue;
    try {
      stored.push(await decodeInkFlowChunk(page.chunk, codec));
    } catch {
      return null;
    }
  }
  const layoutOf = (text: string) =>
    inkNoteLayout(
      text,
      text.split("\n").map(rowsOfLine),
      ROW,
      INK_A4_HEIGHT,
      INK_UNDERLAY.padY(1),
      INK_UNDERLAY.padX(1),
    );
  const layout = layoutOf(pureInkPageText(raw));
  const anchors = anchorLayout(stored, layout, () => layoutOf(legacyInkPageText(raw)));
  const count = Math.max(loaded.length, layout.sheets.length);
  // Placed where they were drawn, then stored again against `layout` below.
  const sheets = inkSheetsFromChunks(stored, anchors.hashes, anchors.blocks, INK_A4_HEIGHT, count);
  const chunks = inkChunksFromSheets(sheets, layout.blocks, layout.hashes, INK_A4_HEIGHT);
  const pages: InkStoredPage[] = [];
  const ids = loaded.map((page) => page.chunkId);
  for (const [k, sheet] of sheets.entries()) {
    let chunkId = loaded[k]?.chunkId;
    if (chunkId === undefined) {
      chunkId = typedCore().nextInkChunkId(ids);
      ids.push(chunkId);
    }
    const prior = loaded[k]?.chunk ?? null;
    if (sheet.strokes.length === 0) {
      if (prior) await store.remove(noteId, chunkId);
      pages.push({ chunkId, chunk: null, paper: meta.paper });
      continue;
    }
    const bytes = await encodeInkFlowChunk(chunks[k]!.page, chunks[k]!.section, codec);
    if (!prior || !sameBytes(prior, bytes)) await store.write(noteId, chunkId, bytes);
    pages.push({ chunkId, chunk: await encodeInkChunk(sheet, codec), paper: meta.paper });
  }
  return { pages, layout };
}

/**
 * The note's text as older builds laid it out: their patterns missed figure and
 * background lines whose path holds spaces or brackets, so those stayed as blocks.
 */
function legacyInkPageText(text: string): string {
  const BACKGROUND = /^!\[page background\]\((?:vault:|paperimg:)[^)\s]+\)$/;
  const FIGURE = /^!\[figure ([^\]]*)\]\((?:vault:|paperimg:)[^)\s]+\)$/;
  return text
    .split(/\r?\n/)
    .filter((line) => !BACKGROUND.test(line.trim()) && !FIGURE.test(line.trim()))
    .join("\n")
    .trim();
}

/** The layout the stored chunks were anchored on: `layout`, unless the older one matches more of their blocks. */
function anchorLayout(stored: InkStoredSheet[], layout: InkNoteLayout, legacy: () => InkNoteLayout): InkNoteLayout {
  const savedHashes = stored.flatMap((sheet) => Array.from(sheet.section.blockHashes));
  if (savedHashes.length === 0) return layout;
  const matches = (hashes: ArrayLike<number>) => {
    const now = new Set(Array.from(hashes));
    return savedHashes.filter((hash) => now.has(hash)).length;
  };
  const older = legacy();
  return matches(older.hashes) > matches(layout.hashes) ? older : layout;
}

/** The version 2 chunk to store for sheet `index`, from its version 1 bytes; null when it has no strokes. */
export async function flowingSheetChunk(
  bytes: Uint8Array | null,
  index: number,
  layout: InkNoteLayout,
  codec: InkChunkCodec | undefined = availableInkChunkCodec(),
): Promise<Uint8Array | null> {
  if (!bytes) return null;
  const page = pageFromChunk(await decodeInkChunk(bytes, codec));
  if (page.strokes.length === 0) return null;
  // Sheet `index` sits `index` sheets down the column; the blanks before it only place it.
  const sheets = [...Array.from({ length: index }, () => ({ ...page, strokes: [], lines: [] })), page];
  const chunk = inkChunksFromSheets(sheets, layout.blocks, layout.hashes, INK_A4_HEIGHT)[index]!;
  return encodeInkFlowChunk(chunk.page, chunk.section, codec);
}

/**
 * The worker's save of the merged page (every sheet as one surface) cut back
 * into `count` sheets' version 1 bytes; null for a sheet with no strokes.
 */
export async function flowingSheetsFromSave(
  bytes: Uint8Array | null,
  count: number,
  codec: InkChunkCodec | undefined = availableInkChunkCodec(),
): Promise<(Uint8Array | null)[]> {
  if (!bytes) return Array.from({ length: count }, () => null);
  const merged = pageFromChunk(await decodeInkChunk(bytes, codec));
  return Promise.all(
    splitSheets(merged, INK_A4_HEIGHT, count).map((sheet) =>
      sheet.strokes.length > 0 ? encodeInkChunk(sheet, codec) : null,
    ),
  );
}

/** `store` for a view that only shows: a load's rewrites of moved ink are dropped. */
export function readOnlyInkChunks(store: InkChunkStore): InkChunkStore {
  return Object.create(store, {
    write: { value: async () => {} },
    remove: { value: async () => {} },
  }) as InkChunkStore;
}

/**
 * A flowing note's text as one page. Text a sheet wrote into its own slot
 * (recognition, figures) follows the note's text, so no page marker is written.
 */
export function flowingNoteText(texts: readonly string[]): string[] {
  return [texts.filter((text) => text.trim().length > 0).join("\n\n")];
}
