/**
 * A canvas is drawn on as one ink board: the ink page's own pen, eraser and
 * chunk store, on a single page as big as a chunk can hold. Cards stay in the
 * `.canvas` file in JSON Canvas pixels (so Obsidian still reads it); the board
 * measures in 0.1 mm, with the canvas origin at its centre and
 * `BOARD_UNITS_PER_PX` units to a canvas pixel.
 *
 * Ink once kept in the file as `wfInk` moves into the board's chunk the first
 * time the canvas opens; the file then drops the field.
 */
import { INK_COORD_LIMIT, decodeInkChunk, encodeInkChunk, pageFromChunk, type InkColour, type InkPage, type InkStroke } from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";
import type { InkChunkStore } from "@/features/ink/application/parts-1";
import { PAPER_INK_SLOTS } from "@/features/ink/render/map-ink-colour";

import { setInk, type CanvasFile } from "./canvas-doc";
import { decodeStroke, readInk, type InkStroke as CanvasStroke } from "./freeform-ink";
import { MIN_SIZE } from "./freeform-geometry";

export const BOARD_SIZE = INK_COORD_LIMIT;
/** Where the canvas's (0, 0) sits on the board. */
export const BOARD_ORIGIN = Math.ceil(INK_COORD_LIMIT / 2);
export const BOARD_UNITS_PER_PX = 2;

const clamp = (value: number) => Math.min(BOARD_SIZE, Math.max(0, Math.round(value)));

/** A canvas pixel coordinate on the board, clamped onto it. */
export function toBoard(px: number): number {
  return clamp(BOARD_ORIGIN + px * BOARD_UNITS_PER_PX);
}

/** A board coordinate in canvas pixels. */
export function fromBoard(units: number): number {
  return (units - BOARD_ORIGIN) / BOARD_UNITS_PER_PX;
}

/** The CSS transform that draws canvas pixels on a board drawn at `scale` CSS px per unit. */
export function boardPageTransform(scale: number): string {
  const at = BOARD_ORIGIN * scale;
  return `translate(${at}px, ${at}px) scale(${BOARD_UNITS_PER_PX * scale})`;
}

/** The canvas point under a client point, on a board whose box starts at `rect`. */
export function canvasPointAt(
  client: { x: number; y: number },
  rect: { left: number; top: number },
  scale: number,
): { x: number; y: number } {
  return { x: fromBoard((client.x - rect.left) / scale), y: fromBoard((client.y - rect.top) / scale) };
}

/** The box a Text tool drag from `a` to `b` draws, or `null` for a click (too small to be a box). */
export function dragBox(
  a: { x: number; y: number },
  b: { x: number; y: number },
): { x: number; y: number; width: number; height: number } | null {
  const width = Math.round(Math.abs(b.x - a.x));
  const height = Math.round(Math.abs(b.y - a.y));
  if (width < MIN_SIZE && height < MIN_SIZE) return null;
  return {
    x: Math.round(Math.min(a.x, b.x)),
    y: Math.round(Math.min(a.y, b.y)),
    width: Math.max(MIN_SIZE, width),
    height: Math.max(MIN_SIZE, height),
  };
}

const SLOT_OF_HEX = new Map(Object.entries(PAPER_INK_SLOTS).map(([slot, hex]) => [hex.toLowerCase(), slot as InkColour]));

/** A `wfInk` stroke as a board stroke: same place, width, tool and colour slot. */
export function boardStroke(stroke: CanvasStroke): InkStroke {
  const points = decodeStroke(stroke).flatMap((p) => [toBoard(p.x), toBoard(p.y)]);
  return {
    points,
    pressures: stroke.r ? stroke.r.slice(0, points.length / 2) : [],
    width: stroke.w * BOARD_UNITS_PER_PX,
    tool: stroke.t === "highlighter" ? "highlighter" : "pen",
    colour: SLOT_OF_HEX.get(stroke.c.toLowerCase()) ?? "text",
    t0: 0,
    shape: "none",
    lineIndex: -1,
  };
}

/**
 * The store with a way to wait for its writes: the board saves its page as it
 * unmounts, and an import's migration must start only after that save lands.
 */
export function settlingChunks(store: InkChunkStore): InkChunkStore & { settled(): Promise<void> } {
  const pending = new Set<Promise<void>>();
  const track = (write: Promise<void>) => {
    pending.add(write);
    write.then(
      () => pending.delete(write),
      () => pending.delete(write),
    );
    return write;
  };
  return {
    read: (noteId, chunkId) => store.read(noteId, chunkId),
    write: (noteId, chunkId, bytes) => track(store.write(noteId, chunkId, bytes)),
    remove: (noteId, chunkId) => track(store.remove(noteId, chunkId)),
    list: (noteId) => store.list(noteId),
    ...(store.prepareNote ? { prepareNote: store.prepareNote.bind(store) } : {}),
    settled: async () => {
      await Promise.allSettled([...pending]);
    },
  };
}

const emptyBoard = (): InkPage => ({ width: BOARD_SIZE, height: BOARD_SIZE, paper: "blank", background: 0, strokes: [], lines: [] });

/**
 * Moves the file's `wfInk` strokes into the board's chunk and resolves the file
 * without them, or `null` when it holds none. The chunk is written first: a
 * crash before the file saves leaves the strokes in both, never in neither.
 */
export async function migrateCanvasInk(chunks: InkChunkStore, path: string, file: CanvasFile): Promise<CanvasFile | null> {
  const strokes = readInk(file.wfInk);
  if (strokes.length === 0) return null;
  const chunkId = (await chunks.list(path))?.[0] ?? typedCore().nextInkChunkId([]);
  const bytes = await chunks.read(path, chunkId);
  const page = bytes ? pageFromChunk(await decodeInkChunk(bytes)) : emptyBoard();
  const board: InkPage = { ...page, width: BOARD_SIZE, height: BOARD_SIZE, strokes: [...page.strokes, ...strokes.map(boardStroke)] };
  await chunks.write(path, chunkId, await encodeInkChunk(board));
  return setInk(file, []);
}
