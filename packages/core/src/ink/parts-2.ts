import { rust } from "../shared/rust.js";

// --- ink-note ---
/** Types for ink-note. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
/* -------------------------------------------------------------------------
 * Vocabulary
 * ---------------------------------------------------------------------- */

/** Tools a stroke can be drawn with. `shape` is a snapped or rough figure. */
export const INK_TOOLS = ["pen", "highlighter", "shape"] as const;

export type InkTool = (typeof INK_TOOLS)[number];

/**
 * The palette a stroke's colour indexes into. Names, never hex, so a theme change recolours old ink.
 * The chunk stores the index: append only (older readers fall back to the first entry).
 * First six are theme tokens; the rest are the PDF reader's marker colours (`READER_ANNOTATION_COLORS`).
 */
export const INK_THEME_COLOURS = ["text", "accent", "warn", "good", "info", "danger"] as const;

export const INK_MARKER_COLOURS = [
  "yellow",
  "red",
  "green",
  "blue",
  "purple",
  "pink",
  "orange",
  "grey",
] as const;

export const INK_COLOURS = ["text", "accent", "warn", "good", "info", "danger", "yellow", "red", "green", "blue", "purple", "pink", "orange", "grey"] as const;

export type InkColour = (typeof INK_COLOURS)[number];

/**
 * Page backgrounds, painted from CSS tokens. Order is the binary enum (`ink-binary` byte 20):
 * append only, older readers fall back to blank.
 */
export const INK_PAPERS = ["blank", "dotted", "ruled", "grid", "wide"] as const;

export type InkPaper = (typeof INK_PAPERS)[number];

/** An optional snapped shape replacing a stroke's freehand path. */
export const INK_SHAPES = ["none", "line", "rect", "ellipse", "arrow"] as const;

export type InkShape = (typeof INK_SHAPES)[number];

/** Which hand the writer uses. Only the palm-rejection quadrant rule reads it. */
export const INK_HANDS = ["right", "left"] as const;

export type InkHand = (typeof INK_HANDS)[number];

/* -------------------------------------------------------------------------
 * Geometry
 * ---------------------------------------------------------------------- */

/** A4 at 10 units per mm: the default page, in 0.1 mm. */
export const INK_A4_WIDTH = 2100;

export const INK_A4_HEIGHT = 2970;

/** Coordinates are `Int16` in the container, so no page may exceed this. */
export const INK_COORD_LIMIT = 32767;

/** Points per stroke: the container stores a stroke's length as a `Uint16`. */
export const INK_STROKE_MAX_POINTS = 65_535;

/** Strokes per page: soft. Past it the ink bar warns and keeps drawing (§4.7). */
export const INK_PAGE_STROKE_BUDGET = 5_000;

/** Pages per note, unchanged (§4.7). */
export const INK_NOTE_MAX_PAGES = 50;

/** Rounding tolerance for a packed stroke, in 0.1 mm (0.12 mm). */
export const INK_PACK_TOLERANCE = 1.2;

/**
 * Pressure deviation, out of 255, that keeps a point the centreline does not need, so a press or lift
 * inside a straight run keeps its taper (§4.4).
 */
export const INK_PACK_PRESSURE_TOLERANCE = 20;

/** One stroke as the model holds it: absolute points, names, no deltas. */
export interface InkStroke {
  /** Absolute positions in 0.1 mm as `[x0, y0, x1, y1, …]`. Always even. */
  points: readonly number[];
  /** Pressure per point, 0–255, or `[]` when the device reports none. */
  pressures: readonly number[];
  /** Base nib width in 0.1 mm, before per-point pressure and velocity. */
  width: number;
  tool: InkTool;
  colour: InkColour;
  /** Stroke start, ms from page creation. Segmentation needs gaps, not times. */
  t0: number;
  shape: InkShape;
  /** Line this stroke was segmented into, `-1` when it never was. */
  lineIndex: number;
}

/**
 * One recognised line of a page. Stroke indices, not objects: that is what the container stores and
 * lets "copy as text" map a line back to its strokes.
 */
export interface InkLineRecord {
  strokeStart: number;
  strokeCount: number;
  yMin: number;
  yMax: number;
  /** The *recognised* text. The note body holds the *accepted* text (§4.2). */
  text: string;
  /** Engine score mapped to `[0, 1]`; `1` once a human corrected the line. */
  confidence: number;
}

/** A page as the model holds it: absolute geometry plus its recognised lines. */
export interface InkPage {
  width: number;
  height: number;
  paper: InkPaper;
  /** Index into the note's attachments for a page image; `0` is none. */
  background: number;
  strokes: readonly InkStroke[];
  lines: readonly InkLineRecord[];
}

/* -------------------------------------------------------------------------
 * Packing a stroke for storage
 * ---------------------------------------------------------------------- */

export interface PackedInkStroke {
  points: number[];
  pressures: number[];
}

/* -------------------------------------------------------------------------
 * Frontmatter
 * ---------------------------------------------------------------------- */

/** The `weaveforge-type` an ink note carries. */
export const INK_NOTE_TYPE = "ink_page";

export interface InkNoteMeta {
  /** Page count as declared; the sidecar directory is what actually holds them. */
  pages: number;
  paper: InkPaper;
  /** Chunk ids, in reading order. Order is metadata; identity is the filename. */
  pageOrder: readonly string[];
  /** Mean recognition confidence, `0` when the note has never been recognised. */
  recognised: number;
  /** The engine that produced the text layer, or `null` for none yet. */
  engine: string | null;
  hand: InkHand;
}

/* -------------------------------------------------------------------------
 * The ink header inside a stored body
 * ---------------------------------------------------------------------- */

/**
 * The first line of an ink note's stored body: the §4.2 `ink:` metadata as one HTML comment, since a
 * database note is only `title + body`. The mirror lifts it into frontmatter and back.
 */
export const INK_BODY_HEADER = "<!-- weaveforge-ink";

const INK_BODY_HEADER_LINE = /^<!--\s*weaveforge-ink\b([^]*?)-->[ \t]*\r?\n?/;

/**
 * A header line that is not the first line is damage (e.g. a cut-off copy); only the first is
 * metadata. Stray ones are dropped here so the next save heals the note.
 */
const STRAY_HEADER_LINE = /^<!--\s*weaveforge-ink\b[^\n]*(?:\r?\n|$)/;

/* -------------------------------------------------------------------------
 * The text layer in the body
 * ---------------------------------------------------------------------- */

const PAGE_MARKER = /^<!--\s*page\s+\d+\s*-->$/;

/* -------------------------------------------------------------------------
 * A page's background: an attachment (§4.8)
 * ---------------------------------------------------------------------- */

/** The alt text that marks an image ref as a page's background rather than a figure. */
export const INK_BACKGROUND_ALT = "page background";

const BACKGROUND_LINE = /^!\[page background\]\(vault:([^)\s]+)\)$/;

/* -------------------------------------------------------------------------
 * The strokes on disk: `notes/foo.ink.md` keeps its pages in `notes/foo.ink/`
 * ---------------------------------------------------------------------- */

/** The old top-level `.ink/<weaveforge-id>/` folder, read only by the one-time migration. */
export const LEGACY_INK_DIR = ".ink";

/** Chunk file extension: one page, columnar binary, compressed. */
export const INK_CHUNK_EXT = ".inkb";

/** Ids are woven through a path, so anything path-shaped is refused. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// --- recognise ---
/**
 * Recognition: the contract every handwriting engine implements and their preference order (§5.1–§5.2).
 * Pure types and policy: no engine, platform or I/O, so a note with no engine stays valid.
 * Online (trajectory) engines are preferred; image OCR is not in the order.
 */
/** A line of strokes, as segmentation hands it to an engine. */
export interface InkLine {
  strokes: InkStroke[];
  yBand: [number, number];
}

/** What an engine returned for one line. */
export interface RecognisedLine {
  text: string;
  /** Engine score mapped to `[0, 1]`; `1` marks a human-corrected line. */
  conf: number;
  /** Other readings the engine offered, best first, for the correction UI. */
  alternatives?: string[];
}

/** What an engine is given besides the strokes. */
export interface InkRecognitionHints {
  /**
   * Words the note likely contains (titles, citation keys). Windows Ink takes it as a guide; otherwise
   * `vocab-match.ts` is the post-pass.
   */
  vocabulary: string[];
  /** BCP 47 tag. Engines are told the language rather than guessing. */
  lang: string;
}

export interface InkRecogniser {
  /** Stable id, written into the note's `ink-engine` so a reader knows what ran. */
  readonly id: string;
  /** Whether it works with no network. Everything preferred here does. */
  readonly offline: boolean;
  /** Whether it consumes stroke trajectories rather than bitmaps. */
  readonly online: boolean;
  available(): Promise<boolean>;
  recognise(lines: InkLine[], hints: InkRecognitionHints): Promise<RecognisedLine[]>;
}

/**
 * The engines this build knows of, in the order they are tried (§5.2). Only `windows-ink`
 * (`InkAnalyzer`, offline, via a stdio helper). Engines the build cannot run are not listed, and no
 * cloud engine is: an ink note's text is read on the machine.
 */
export const INK_ENGINES = [
  { id: "windows-ink@1", offline: true, online: true, platform: "desktop-windows" },
] as const;

export type InkEngineId = (typeof INK_ENGINES)[number]["id"];

/** Where an engine can run, so a selector does not offer a desktop-only one. */
export type InkEnginePlatform = (typeof INK_ENGINES)[number]["platform"];

/**
 * The first engine that says it is available, or `null`. `available()` may be slow, so the caller
 * keeps the winner for the session. Opt-in engines are passed in; this enables nothing itself.
 */
export async function selectInkRecogniser(
  candidates: readonly InkRecogniser[],
): Promise<InkRecogniser | null> {
  const ordered = [...candidates].sort((a, b) => rust().inkEngineRank(a.id) - rust().inkEngineRank(b.id));
  for (const recogniser of ordered) {
    try {
      if (await recogniser.available()) return recogniser;
    } catch {
      // An engine that throws while probing is an engine that is not available.
      // The next one gets its turn rather than the page losing its text layer.
    }
  }
  return null;
}

/**
 * Below this a line is shown dotted in the text layer and can be corrected. Read at
 * call time from the Rust core (`INK_UNSURE_CONFIDENCE`), so there is one number.
 */
export function inkUnsureConfidence(): number {
  return rust().inkUnsureConfidence();
}

/** Whether a recognised line should be marked unsure (Rust `is_unsure_confidence`). */
export function isUnsureLine(line: RecognisedLine): boolean {
  return rust().isUnsureLine(line);
}

/**
 * An engine's own score, mapped to `[0, 1]` (Rust `map_ink_confidence`). Pass `scale` for an engine
 * with a different calibration.
 */
export function mapInkConfidence(raw: number, scale = 1): number {
  return rust().mapInkConfidence(raw, scale);
}

/**
 * The mean confidence of a page's lines (Rust `ink_page_confidence`). Lines the
 * user corrected count as certain, so a fix never lowers the number.
 */
export function inkPageConfidence(lines: readonly RecognisedLine[]): number {
  return rust().inkPageConfidence(lines);
}

/**
 * The vocabulary hints handed to an engine (Rust `ink_vocabulary_hints`):
 * titles and citation keys, trimmed, deduplicated case-insensitively and capped.
 */
export function inkVocabularyHints(
  sources: readonly (readonly string[])[],
  limit = 500,
): string[] {
  return rust().inkVocabularyHints(sources, limit);
}
