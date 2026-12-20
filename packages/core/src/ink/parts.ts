import type { InkLine } from "./parts-2.js";

// --- decode ---
/** Types for decode. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
/** One word as the engine read it: readings best-first, and the dictionary's verdict on each. */
export interface InkWordReadings {
  candidates: readonly string[];
  /** Parallel to `candidates`; absent or null when the machine had no dictionary for the language. */
  known?: readonly boolean[] | null;
  /** This word and the next read as one, when the dictionary knows the joined reading. */
  join?: string | null;
}

/**
 * The most an engine's line may score. `1` is reserved for a person's correction, which `recognisePage`
 * keeps through re-runs.
 */
export const INK_ENGINE_MAX_CONFIDENCE = 0.95;

/** How much each unsure word costs a line, as a share of its words. */
const UNSURE_PENALTY = 0.5;

/** Line alternatives offered for correction. */
const MAX_LINE_ALTERNATIVES = 4;

interface Chosen {
  text: string;
  sure: boolean;
  /** The engine's own pick was a non-word, even if another reading was kept. */
  doubted?: boolean;
  /** The other readings worth offering, best first. */
  others: string[];
}

// --- figure ---
/**
 * Figures: images placed on a page as image refs in its text layer (`![figure x=… y=… w=… h=…](vault:…)`),
 * so they move with the page under the CRDT and survive in git. Tokens are page units (0.1 mm), except
 * `c`: crop insets as percentages (non-destructive). Parsing and box maths are Rust (`ink::figure`).
 */
/** The alt text that marks an image ref as a placed figure rather than prose. */
export const FIGURE_ALT = "figure";

/** An image placement: where on the page, how big, and how much of it shows. */
export interface FigureGeometry {
  /** The attachment this figure shows, without the `vault:` scheme. */
  path: string;
  /** The box's top-left corner from the page's top-left, in page units. */
  x: number;
  y: number;
  /** The box's size, in page units. */
  w: number;
  h: number;
  /**
   * How much of the image is cropped off, as percentages of its own box:
   * `[left, top, right, bottom]`, each 0–99. Absent or null means the whole image.
   */
  crop?: [number, number, number, number];
}

/** A box in page units. */
type Box = { x: number; y: number; w: number; h: number };

/** Where a figure moves in the page's stacking order. */
export type FigureOrderStep = "front" | "forward" | "backward" | "back";

/** A handle on a figure's box: a corner or an edge. */
export type FigureHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** The handles a box shows, in reading order. */
export const FIGURE_HANDLES: readonly FigureHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

// --- segment ---
/** Types for segment. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
/** Idle gap after which a stroke starts a new line rather than joining one. */
export const INK_GROUP_WINDOW_MS = 2_000;

/**
 * How far a stroke's centre may sit from the line's, as a fraction of the
 * running median stroke height. 0.6 admits a descender and a capital without
 * letting the line below join in.
 */
export const INK_LINE_BAND_RATIO = 0.6;

export interface InkSegmentation {
  /** Lines in reading order, top to bottom. */
  lines: InkLine[];
  /** The line each **input** stroke went into, `-1` when it was not segmented. */
  lineOfStroke: number[];
}

/** What recognition produced for one line, if anything. */
export interface RecognisedLineText {
  text: string;
  confidence: number;
}

// --- smooth ---
/** Types for smooth. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
/**
 * Stroke smoothing at commit: resample to even spacing, then a two-sample binomial kernel with ends
 * pinned. Non-causal (no lag), removes sample-rate wobble, rounds corners under half a millimetre.
 */

/** Spacing the stroke is resampled to before smoothing, in 0.1 mm. */
export const INK_SMOOTH_SPACING = 3;

/** Smoothing passes of the five-tap binomial kernel. */
export const INK_SMOOTH_PASSES = 2;

export interface SmoothedInkStroke {
  points: number[];
  pressures: number[];
}

// --- stroke-packer ---
/**
 * Packing a stroke for storage while it is written: points are only appended,
 * so the stroke committed on lift is the last one drawn. The packer lives in
 * the Rust core (wf-core `ink::stroke_packer`); these are its shapes.
 */
export interface InkStrokePackerOptions {
  tolerance?: number;
  maxPoints?: number;
  pressureTolerance?: number;
}

/** A live packer for one stroke, as the Rust core builds it. */
export interface LiveInkStrokePacker {
  /** Add the pen's next sample, in 0.1 mm, with its 0–255 pressure if it has one. A non-finite one is skipped. */
  push(x: number, y: number, pressure?: number | null): void;
  /** The stroke so far, as flat x,y pairs: every kept point, then the pen's latest sample. */
  points(): Float64Array;
  /** One pressure byte per point of `points()`. */
  pressures(): Float64Array;
}

// --- width ---
/** Types for width. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
/**
 * Ink nib widths, in tenths of a millimetre, for ink notes (the reader's helpers are in PDF units).
 * A page is A4 at 2100 × 2970 units, well inside the chunk's `Int16` range.
 */

/** Units per millimetre. Every width and coordinate in ink notes is in these. */
export const INK_WIDTH_UNITS_PER_MM = 10;

/**
 * The pen widths the ink bar offers, in 0.1 mm: 0.1, 0.3, 0.5 and 0.7 mm, the rendered width at rest
 * pressure.
 */
export const INK_PEN_WIDTHS = [1, 3, 5, 7] as const;

/** The default pen, 0.3 mm, and the fallback width; the sheet's text is sized to match (`INK_UNDERLAY`). */
export const INK_PEN_WIDTH = 3;

/** Highlighter nib: 6 mm, the width the plan and the prototype both name. */
export const INK_HIGHLIGHTER_WIDTH = 60;

/**
 * The highlighter widths the ink bar offers, in 0.1 mm: 3, 4.5, 6 and 9 mm, all at or above
 * `INK_HIGHLIGHTER_MIN_WIDTH`.
 */
export const INK_HIGHLIGHTER_WIDTHS = [30, 45, 60, 90] as const;

/**
 * At or above this width a stroke is painted as a highlighter. Fallback only: the stored `tool` field
 * is authoritative.
 */
export const INK_HIGHLIGHTER_MIN_WIDTH = 25;

/** Tightest and widest a nib may be: 0.1 mm to 20 mm. */
export const INK_MIN_WIDTH = 1;

export const INK_MAX_WIDTH = 200;

/** Speed at which the velocity taper reaches its floor, in 0.1 mm per ms. */
export const INK_VELOCITY_FULL_TAPER = 4;

/** How much thinner a stroke gets at full speed: 20 % off the base width. */
export const INK_VELOCITY_TAPER = 0.2;

/** Lightest and heaviest a pressure of 0 and 1 scale the base width by. */
export const INK_PRESSURE_MIN_FACTOR = 0.7;

export const INK_PRESSURE_MAX_FACTOR = 1.3;

// --- zoom ---
/** Types for zoom. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
/**
 * The one zoom table for ink: the note canvas and the ink reader, through
 * every input (bar buttons, presets, keys, wheel and pinch).
 */

/** Smallest ink zoom: half size. */
export const INK_ZOOM_MIN = 0.5;

/** Largest ink zoom: four times. */
export const INK_ZOOM_MAX = 4;

/** One zoom-in or zoom-out step, as a factor. */
export const INK_ZOOM_STEP = 1.25;
