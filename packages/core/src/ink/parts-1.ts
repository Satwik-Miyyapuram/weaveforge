import { rust } from "../shared/rust.js";
import type { InkPage, InkPaper } from "./parts-2.js";

// --- ink-binary ---
/**
 * The ink chunk: one page, columnar binary, compressed (§4.3). Every field is a typed-array view
 * over the decoded buffer, so reading a page is O(1) with no parse.
 *
 * Layout, all integers little-endian, every section aligned to its own element
 * size so a view over it is legal:
 *
 * ```
 * CHUNK
 *   magic   u8[4]  "WFIK"
 *   version u16
 *   flags   u16    bit 0 = body is compressed
 *   bodySize      u32      uncompressed length of the body
 *   payloadSize   u32      bytes that follow the 16-byte header
 *   payload  u8[payloadSize]
 *
 * BODY
 *   pointCount  u32   strokeCount u32   lineCount u32   textBytes u32
 *   width u16   height u16   paper u8   background u8   reserved u16
 *   strokePointOffset u32[strokeCount]
 *   strokePointCount  u16[strokeCount]
 *   strokeWidth       u8 [strokeCount]
 *   strokeTool        u8 [strokeCount]
 *   strokeColour      u8 [strokeCount]
 *   strokeShape       u8 [strokeCount]
 *   strokeLine        i16[strokeCount]
 *   strokeT0          u32[strokeCount]
 *   points            i16[pointCount * 3]   // x0,y0,p0, then dx,dy,p per point
 *   lineStrokeStart   u16[lineCount]
 *   lineStrokeCount   u16[lineCount]
 *   lineYMin          i16[lineCount]
 *   lineYMax          i16[lineCount]
 *   lineTextOffset    u32[lineCount]
 *   lineTextLength    u16[lineCount]
 *   lineConfidence    u8 [lineCount]
 *   texts             u8 [textBytes]
 * ```
 *
 * Coordinates are delta-encoded per stroke; each stroke's first point is absolute. Pressure is
 * interleaved as the third `Int16` (compresses smaller than a separate plane).
 * Decode is strict: a chunk is untrusted input, so every count, offset and length is checked first.
 */
/** Four bytes at the head of every chunk, so a foreign file is refused at once. */
export const INK_CHUNK_MAGIC = "WFIK";

/** Bumped when the layout changes; a version this code does not know is refused. Version 3 may hold quarter units. */
export const INK_CHUNK_VERSION = 3;

/** Bit 0 of `flags`: the body is compressed and must be inflated first. */
export const INK_CHUNK_FLAG_COMPRESSED = 0x1;

/** The 16-byte chunk header. */
export const INK_CHUNK_HEADER_BYTES = 16;

/*
 * The raw-threshold rule (`inkChunkRawThreshold`, `inkChunkShouldTryCompress`,
 * `inkChunkStoresCompressed`) lives in Rust: below the threshold a body is stored
 * raw, so tooling can read it without a codec. Read through `rust()` at call time.
 */

/** Sidecar budget per note, hard (§4.7). At ~50 kB/page, ~150 dense pages. */
export const INK_NOTE_MAX_BYTES = 8 * 1024 * 1024;

/** Points one chunk may hold: 5 000 strokes at the 400-point cap, exactly. */
export const INK_CHUNK_MAX_POINTS = 2_000_000;

/** Strokes one chunk may hold. `u16` line ranges and the soft budget both sit under it. */
export const INK_CHUNK_MAX_STROKES = 65_535;

/** Raised for anything a chunk claims that its own bytes do not support. */
export class InkChunkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InkChunkError";
  }
}

/* -------------------------------------------------------------------------
 * Codecs
 * ---------------------------------------------------------------------- */

/**
 * How a chunk's body is compressed; injected because it differs by runtime (desktop brotli, web
 * deflate-raw). Pin brotli quality to 5: Node's default 11 is orders of magnitude slower.
 */
export interface InkChunkCodec {
  readonly id: string;
  compress(bytes: Uint8Array): Promise<Uint8Array>;
  decompress(bytes: Uint8Array): Promise<Uint8Array>;
}

/** Stores everything raw. Correct, honest, and the codec tests run against it. */
export const identityInkChunkCodec: InkChunkCodec = {
  id: "identity",
  compress: (bytes) => Promise.resolve(bytes),
  decompress: (bytes) => Promise.resolve(bytes),
};

/* -------------------------------------------------------------------------
 * Rust calls
 * ---------------------------------------------------------------------- */

/** Run a Rust chunk call, raising its refusal as an `InkChunkError`. */
function chunkCall<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    if (error instanceof InkChunkError) throw error;
    throw new InkChunkError(error instanceof Error ? error.message : String(error));
  }
}

/* -------------------------------------------------------------------------
 * Encoding
 * ---------------------------------------------------------------------- */

/**
 * Pack a page into an uncompressed body (Rust `encode_ink_chunk_body`).
 *
 * Throws rather than truncates when a page exceeds what the format can hold: a
 * silently clipped stroke is a lost stroke, and the ink bar's job is to refuse
 * the stroke at the point it is drawn.
 */
export function encodeInkChunkBody(page: InkPage): Uint8Array {
  return chunkCall(() => rust().encodeInkChunkBody(page));
}

/**
 * Frame an uncompressed chunk body with its header, compressing only when the body crosses the
 * raw threshold and the codec actually shrinks it. Shared by v1 (`encodeInkChunk`) and v2 flow
 * chunks (`encodeInkFlowChunk`).
 */
export async function packInkChunk(
  body: Uint8Array,
  makeHeader: (bodySize: number, payloadSize: number, compressed: boolean) => Uint8Array,
  codec: InkChunkCodec = identityInkChunkCodec,
): Promise<Uint8Array> {
  const core = rust();
  let payload = body;
  let compressed = false;
  if (core.inkChunkShouldTryCompress(body.length)) {
    const packed = await codec.compress(body);
    if (core.inkChunkStoresCompressed(body.length, packed.length)) {
      payload = packed;
      compressed = true;
    }
  }

  const chunk = new Uint8Array(INK_CHUNK_HEADER_BYTES + payload.length);
  chunk.set(makeHeader(body.length, payload.length, compressed), 0);
  chunk.set(payload, INK_CHUNK_HEADER_BYTES);
  return chunk;
}

/**
 * Pack a page into a chunk: a small body is stored raw, a large one compressed only when the codec
 * actually beat the raw bytes.
 */
export async function encodeInkChunk(
  page: InkPage,
  codec: InkChunkCodec = identityInkChunkCodec,
): Promise<Uint8Array> {
  const core = rust();
  return packInkChunk(
    encodeInkChunkBody(page),
    (bodySize, payloadSize, compressed) => core.inkChunkHeaderBytes(bodySize, payloadSize, compressed),
    codec,
  );
}

/* -------------------------------------------------------------------------
 * Decoding
 * ---------------------------------------------------------------------- */

/**
 * A decoded chunk, as views over the chunk's own buffer (no copies). Treat them as read-only: they
 * alias the buffer. The model is built on demand by `pageFromChunk`.
 */
export interface InkChunkView {
  readonly version: number;
  readonly flags: number;
  readonly width: number;
  readonly height: number;
  readonly paper: InkPaper;
  readonly background: number;
  readonly pointCount: number;
  readonly strokeCount: number;
  readonly lineCount: number;
  readonly strokePointOffset: Uint32Array;
  readonly strokePointCount: Uint16Array;
  readonly strokeWidth: Uint8Array;
  readonly strokeTool: Uint8Array;
  readonly strokeColour: Uint8Array;
  readonly strokeShape: Uint8Array;
  readonly strokeLine: Int16Array;
  readonly strokeT0: Uint32Array;
  /**
   * `[x, y, p]` triples: the x and y are absolute at each stroke's first point
   * and deltas within the stroke; the pressure is always absolute.
   */
  readonly points: Int16Array;
  readonly lineStrokeStart: Uint16Array;
  readonly lineStrokeCount: Uint16Array;
  readonly lineYMin: Int16Array;
  readonly lineYMax: Int16Array;
  readonly lineTextOffset: Uint32Array;
  readonly lineTextLength: Uint16Array;
  readonly lineConfidence: Uint8Array;
  readonly texts: Uint8Array;
  /** The checked body every view above aliases. */
  readonly body: Uint8Array;
}

/** The chunk header, readable without inflating anything. */
export interface InkChunkHeader {
  version: number;
  flags: number;
  bodySize: number;
  payloadSize: number;
  /** Total chunk length, so a caller can check a file before reading it all. */
  totalBytes: number;
  compressed: boolean;
}

/** Where a checked body's sections start (Rust `InkChunkLayout`). */
interface InkChunkLayout {
  pointCount: number;
  strokeCount: number;
  lineCount: number;
  textBytes: number;
  strokePointOffset: number;
  strokePointCount: number;
  strokeWidth: number;
  strokeTool: number;
  strokeColour: number;
  strokeShape: number;
  strokeLine: number;
  strokeT0: number;
  points: number;
  lineStrokeStart: number;
  lineStrokeCount: number;
  lineYMin: number;
  lineYMax: number;
  lineTextOffset: number;
  lineTextLength: number;
  lineConfidence: number;
  texts: number;
  total: number;
}

/** A body that passed every check (Rust `InkChunkBodyInfo`). */
export interface InkChunkBodyInfo {
  layout: InkChunkLayout;
  width: number;
  height: number;
  paper: InkPaper;
  background: number;
}

/**
 * Read the 16-byte header (Rust `read_ink_chunk_header`).
 *
 * Separate from decoding because a caller may want the size and the compression
 * flag — a budget check, a file listing, `wf ink dump --header` — without paying
 * for the inflate.
 */
export function readInkChunkHeader(bytes: Uint8Array): InkChunkHeader {
  return chunkCall(() => rust().readInkChunkHeader(bytes));
}

/**
 * Decode an uncompressed body into views over it.
 *
 * Rust checks every count, offset and length against the bytes first; only a
 * body that adds up gets views, so none can read past its end.
 */
export function decodeInkChunkBody(body: Uint8Array): InkChunkView {
  // Every field is read as a typed-array view, and a view needs its offset to be
  // a multiple of its element size *in the buffer*, so a body that starts at an
  // odd byte offset is copied once rather than read unaligned.
  const aligned = body.byteOffset % 8 === 0 ? body : new Uint8Array(body);
  const info = chunkCall(() => rust().checkInkChunkBody(aligned));
  const { layout } = info;
  const { buffer } = aligned;
  const base = aligned.byteOffset;
  const strokes = layout.strokeCount;
  const lines = layout.lineCount;
  return {
    version: INK_CHUNK_VERSION,
    flags: 0,
    width: info.width,
    height: info.height,
    paper: info.paper,
    background: info.background,
    pointCount: layout.pointCount,
    strokeCount: strokes,
    lineCount: lines,
    strokePointOffset: new Uint32Array(buffer, base + layout.strokePointOffset, strokes),
    strokePointCount: new Uint16Array(buffer, base + layout.strokePointCount, strokes),
    strokeWidth: new Uint8Array(buffer, base + layout.strokeWidth, strokes),
    strokeTool: new Uint8Array(buffer, base + layout.strokeTool, strokes),
    strokeColour: new Uint8Array(buffer, base + layout.strokeColour, strokes),
    strokeShape: new Uint8Array(buffer, base + layout.strokeShape, strokes),
    strokeLine: new Int16Array(buffer, base + layout.strokeLine, strokes),
    strokeT0: new Uint32Array(buffer, base + layout.strokeT0, strokes),
    points: new Int16Array(buffer, base + layout.points, layout.pointCount * 3),
    lineStrokeStart: new Uint16Array(buffer, base + layout.lineStrokeStart, lines),
    lineStrokeCount: new Uint16Array(buffer, base + layout.lineStrokeCount, lines),
    lineYMin: new Int16Array(buffer, base + layout.lineYMin, lines),
    lineYMax: new Int16Array(buffer, base + layout.lineYMax, lines),
    lineTextOffset: new Uint32Array(buffer, base + layout.lineTextOffset, lines),
    lineTextLength: new Uint16Array(buffer, base + layout.lineTextLength, lines),
    lineConfidence: new Uint8Array(buffer, base + layout.lineConfidence, lines),
    texts: new Uint8Array(buffer, base + layout.texts, layout.textBytes),
    body: aligned,
  };
}

/** Read a chunk's header and inflate its payload when compressed, verifying the unpacked byte count. */
export async function unpackInkChunk<H extends Pick<InkChunkHeader, "bodySize" | "compressed">>(
  bytes: Uint8Array,
  readHeader: (bytes: Uint8Array) => H,
  codec: InkChunkCodec = identityInkChunkCodec,
): Promise<{ header: H; body: Uint8Array }> {
  const header = readHeader(bytes);
  const payload = bytes.subarray(INK_CHUNK_HEADER_BYTES);
  const body = header.compressed ? await codec.decompress(payload) : payload;
  if (body.length !== header.bodySize) {
    throw new InkChunkError(
      `ink: inflate produced ${body.length} bytes, the header says ${header.bodySize}`,
    );
  }
  return { header, body };
}

/** Read header and decompress payload, checking body size against header. */
export async function inflateInkChunk(
  bytes: Uint8Array,
  codec: InkChunkCodec = identityInkChunkCodec,
): Promise<{ flags: number; body: Uint8Array }> {
  const { header, body } = await unpackInkChunk(bytes, readInkChunkHeader, codec);
  return { flags: header.flags, body };
}

/** Decode a whole chunk, inflating first when its flag says so. */
export async function decodeInkChunk(
  bytes: Uint8Array,
  codec: InkChunkCodec = identityInkChunkCodec,
): Promise<InkChunkView> {
  const { flags, body } = await inflateInkChunk(bytes, codec);
  const view = decodeInkChunkBody(body);
  return { ...view, flags };
}

/**
 * How many bytes a page's body would take (Rust `ink_chunk_body_size`): the
 * same layout arithmetic the encoder uses, so the two cannot disagree.
 */
export function inkChunkBodySize(page: InkPage): number {
  return chunkCall(() => rust().inkChunkBodySize(page));
}

// --- ink-chunk-read ---
/**
 * Reading a chunk as the model (named, absolute coordinates) for segmentation, recognition,
 * `wf ink dump` and tests. Never call it on the pen path; the renderer reads the views.
 */

/**
 * One stroke's points as absolute coordinates, in 0.1 mm — the shape the page
 * buffer wants before it uploads. The walk is Rust `stroke_point_triples`; this
 * only splits its `x, y, pressure` triples into the two typed arrays.
 */
export function chunkStrokePoints(
  view: InkChunkView,
  strokeIndex: number,
): { points: Float64Array; pressures: Uint8Array } {
  const triples = rust().strokePointTriples(view.body, strokeIndex);
  const count = triples.length / 3;
  const points = new Float64Array(count * 2);
  const pressures = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    points[i * 2] = triples[i * 3]!;
    points[i * 2 + 1] = triples[i * 3 + 1]!;
    pressures[i] = triples[i * 3 + 2]!;
  }
  return { points, pressures };
}

/**
 * The whole page as the model (Rust `page_from_chunk_body`).
 *
 * This is the expensive direction on purpose: it materialises numbers for
 * segmentation, recognition, tests and `wf ink dump`, while the renderer reads the
 * views directly. Nothing on the pen path calls it.
 */
export function pageFromChunk(view: InkChunkView): InkPage {
  return rust().pageFromChunkBody(view.body) as InkPage;
}

/** Round-trip an uncompressed body back to the model it was packed from. */
export function pageFromChunkBytes(body: Uint8Array): InkPage {
  return pageFromChunk(decodeInkChunkBody(body));
}
