/**
 * Flowing ink notes (plan `ink-flowing-a4.md`): strokes anchored to markdown
 * blocks, block matching across edits, page breaks, and the version 2 chunk
 * body that stores each stroke's block. All logic is Rust (`ink::flow`,
 * `ink::flow_page`, `ink::chunk_flow`); these wrappers only type it. Units are 0.1 mm.
 */
import { rust } from "../shared/rust.js";
import { InkChunkError, type InkChunkBodyInfo } from "./parts-1.js";
import type { InkPage } from "./parts-2.js";

/** One top-level markdown block as laid out on the text column (Rust `Block`). */
export interface InkFlowBlock {
  left: number;
  /** Top from the note's start. */
  top: number;
  height: number;
}

/** A stroke's offset from a block's top-left, or from the note's start when `block` is null (Rust `Anchor`). */
export interface InkAnchor {
  block: number | null;
  dx: number;
  dy: number;
}

/** One block as pagination sees it, offsets from its top (Rust `PageBlock`). */
export interface InkPageBlock {
  /** Distance to the next block's top. */
  height: number;
  /** Lowest point of the block's ink; 0 without ink. */
  inkBottom: number;
  /** Bottom of each text line, ascending; empty for an unsplittable block. */
  lineBottoms: number[];
}

/** The first block and line on a sheet (Rust `PageBreak`). */
export interface InkPageBreak {
  block: number;
  line: number;
}

/** Each stroke's block and the blocks' fingerprints when saved (Rust `FlowSection`). */
export interface InkFlowSection {
  /** One per stroke: the block index, or null for the note's start. */
  strokeBlocks: (number | null)[];
  blockHashes: number[];
}

/** The anchor of a stroke whose first point is `(x, y)`. */
export function inkAnchorAt(x: number, y: number, blocks: readonly InkFlowBlock[]): InkAnchor {
  return rust().inkAnchorAt(x, y, blocks);
}

/** The stroke origin `anchor` places on the current layout, as `[x, y]`. */
export function inkPlaceAnchor(anchor: InkAnchor, blocks: readonly InkFlowBlock[]): [number, number] {
  const [x, y] = rust().inkPlaceAnchor(anchor, blocks);
  return [x!, y!];
}

/** A block's text hash, blind to whitespace. */
export function inkBlockFingerprint(text: string): number {
  return rust().inkBlockFingerprint(text);
}

/** Each old block's index among the new ones, or null when it is gone. */
export function inkMatchBlocks(old: readonly number[], next: readonly number[]): (number | null)[] {
  return rust().inkMatchBlocks(Uint32Array.from(old), Uint32Array.from(next));
}

/** Anchors moved onto the new blocks; ink of a deleted block keeps its place on the previous one. */
export function inkReanchor(
  anchors: readonly InkAnchor[],
  matched: readonly (number | null)[],
  oldBlocks: readonly InkFlowBlock[],
): InkAnchor[] {
  return rust().inkReanchor(anchors, matched, oldBlocks);
}

/** Where each sheet starts for a text column `pageHeight` tall; an empty note has one sheet. */
export function inkPaginate(blocks: readonly InkPageBlock[], pageHeight: number): InkPageBreak[] {
  return rust().inkPaginate(blocks, pageHeight);
}

/** A page with points relative to each stroke's block, and the section to store beside it. */
export function inkAnchorPage(
  page: InkPage,
  blocks: readonly InkFlowBlock[],
  hashes: readonly number[],
): { page: InkPage; section: InkFlowSection } {
  return rust().inkAnchorPage(page, blocks, Uint32Array.from(hashes));
}

/** A stored page placed on the current layout; `strokeBlocks` must match `blocks` (`inkReanchorSection`). */
export function inkPlacePage(
  page: InkPage,
  strokeBlocks: readonly (number | null)[],
  blocks: readonly InkFlowBlock[],
): InkPage {
  return rust().inkPlacePage(page, strokeBlocks, blocks);
}

/** A stored section moved onto the blocks the note has now; ink of a deleted block is kept. */
export function inkReanchorSection(section: InkFlowSection, hashes: readonly number[]): InkFlowSection {
  return rust().inkReanchorSection(section, Uint32Array.from(hashes));
}

/** Run a Rust chunk call, raising its refusal as an `InkChunkError`. */
function flowCall<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    throw new InkChunkError(error instanceof Error ? error.message : String(error));
  }
}

/** Pack a page and its flow section into an uncompressed version 2 body. */
export function encodeInkFlowChunkBody(page: InkPage, section: InkFlowSection): Uint8Array {
  return flowCall(() => rust().encodeInkFlowChunkBody(page, section));
}

/**
 * Check a version 2 body. Its first `baseLength` bytes are a version 1 body,
 * so strokes decode from `body.subarray(0, baseLength)`.
 */
export function checkInkFlowChunkBody(body: Uint8Array): {
  baseLength: number;
  info: InkChunkBodyInfo;
  section: InkFlowSection;
} {
  return flowCall(() => rust().checkInkFlowChunkBody(body));
}
