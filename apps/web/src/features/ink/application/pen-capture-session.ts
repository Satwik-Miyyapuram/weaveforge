"use client";

/**
 * One stroke's capture, in fields rather than in state.
 *
 * Split out of `use-pen-capture.ts` when that file crossed the repository's
 * hygiene ceiling. The session is the part of capture that never touches
 * React: it is driven by pointer events, writes to its own fields, and tells
 * the worker — which draws — as the stroke grows. The hook that mounts one
 * and the React state around it stay in `use-pen-capture.ts`.
 */

import { type InkColour } from "@weaveforge/core";

import {
  CAPTURE_FLAG_DISPATCHED,
  CAPTURE_FLAG_FIRST,
  CAPTURE_FLAG_PREDICTED,
  type CaptureBatch,
  CaptureStream,
  type FilteredNibSample,
} from "./parts-2";
import { type InkSampleWriter, type InkStrokeHeader } from "./capture-protocol";
import { InkPenGate, type PenClaim, type PenGateEvent } from "./parts-4";

/** One raw sample in the flat batch layout; `null` rows are dropped before the call. */
type RawRow = number[] | null;

/* -------------------------------------------------------------------------
 * The session: samples in, worker out
 * ------------------------------------------------------------------------- */

/** The pointer fields the session reads; a `PointerEvent` satisfies this. */
export interface PenPointerEvent extends PenGateEvent {
  buttons?: number;
  /** The platform event itself, which is what a presenter must be handed. */
  native?: PointerEvent;
  /** Coalesced events, when the platform provides them. */
  getCoalescedEvents?: () => PenPointerEvent[];
  /** Predicted events, used **only** when not delegating (D11). */
  getPredictedEvents?: () => PenPointerEvent[];
  /**
   * The up cuts the stroke where it crosses a sheet edge, and the next piece
   * begins on that crossing: the up's point is then the stroke's last sample.
   */
  endsOnEdge?: boolean;
}

/** The tool in force, which a stroke copies when it begins. */
export interface InkToolChoice {
  width: number;
  tool: InkStrokeHeader["tool"];
  /** The palette name the stroke paints with, never a hex. */
  colour: InkColour;
  pageIndex: number;
}

export interface PenCaptureDeps {
  gate: InkPenGate;
  /** The per-stroke filter; one batched `consume` per pointer update. */
  stream: CaptureStream;
  writer: InkSampleWriter;
  /** Client coordinates to page units in 0.1 mm, `null` when off the page. */
  project: (
    clientX: number,
    clientY: number,
  ) => { x: number; y: number } | null;
  /**
   * The surface's zoom, 1 at 100%. The filter is tuned for the hand's motion at
   * 100%, so it sees page units times this: zoomed in, a small loop is still a
   * hand-sized loop and is not smoothed away. Absent, 1.
   */
  filterScale?: () => number;
  /**
   * The newest filtered sample and its instantaneous width, for the trail.
   * `event` is the dispatched sample — the one a presenter may be handed —
   * and is absent for a coalesced one.
   */
  onLive?: (
    sample: FilteredNibSample,
    width: number,
    event?: PenPointerEvent,
  ) => void;
  /**
   * The worker acknowledged a stroke. The **only** thing a screen may re-render
   * for, once per stroke.
   */
  onStrokeEnd?: (
    header: InkStrokeHeader,
    points: Float32Array,
    pressures: Uint8Array,
  ) => void;
  /** Whether predicted events may be used: false while delegating (§6.2.6). */
  predict?: () => boolean;
  /** How far ahead (ms) a predicted sample may reach; 0 or absent takes all the browser gives. */
  predictionMs?: () => number;
  /** A pointer whose stroke a late palm decision cancelled. */
  onCancelled?: (pointerId: number) => void;
}

/**
 * One stroke's worth of capture, in fields rather than in state.
 *
 * Every method is driven by a pointer event and writes to ref-held fields;
 * nothing calls into React. The worker is told about the live stroke as it grows
 * and is the thing that draws it, so the main thread's whole job is: gate the
 * pointer, filter the sample, forward the batch.
 */
export class PenCaptureSession {
  private strokeId = 0;
  private header: InkStrokeHeader | null = null;
  private pointerId: number | null = null;
  /** The touch the gate is holding back, whose moves the deferral timer reads. */
  private deferredId: number | null = null;
  /** Real samples posted for this stroke; predicted ones ride the live tail and never commit. */
  private realSamples = 0;
  private newest: PenPointerEvent | null = null;
  /** The tool a stroke will use, remembered so a confirmed touch can begin. */
  private tool: InkToolChoice = {
    width: 6,
    tool: "pen",
    colour: "text",
    pageIndex: 0,
  };

  constructor(private readonly deps: PenCaptureDeps) {}

  /** Whether a stroke is in progress. */
  get active(): boolean {
    return this.header !== null;
  }

  /** The stroke the worker is drawing, for a status-bar readout. */
  get activeStrokeId(): number {
    return this.strokeId;
  }

  /** Real samples captured for the stroke in progress. */
  get sampleCount(): number {
    return this.realSamples;
  }

  /** The newest raw event, which the deferral timer tests for movement. */
  get newestEvent(): PenPointerEvent | null {
    return this.newest;
  }

  /** Remember the tool the ink bar is showing. */
  setTool(tool: InkToolChoice): void {
    this.tool = tool;
  }

  /**
   * A pointer went down.
   *
   * Returns the claim so the caller can arm the deferral timer and discard a
   * cancelled stroke. A `defer` is not a stroke yet: nothing is filtered and
   * nothing is sent until {@link confirmTouch} says the touch moved.
   */
  pointerDown(event: PenPointerEvent): PenClaim {
    const claim = this.deps.gate.begin(event);
    for (const pointerId of claim.cancelled) {
      this.deps.onCancelled?.(pointerId);
      if (pointerId === this.pointerId) this.abort();
    }
    if (claim.decision === "defer") {
      this.deferredId = event.pointerId;
      this.newest = event;
    }
    if (claim.decision !== "draw") return claim;
    this.beginStroke(event);
    return claim;
  }

  /** The deferral timer's answer for a deferred touch. */
  confirmTouch(
    at: { x: number; y: number } | null,
    event: PenPointerEvent | null,
  ): void {
    this.deferredId = null;
    const pointerId = event?.pointerId ?? this.pointerId;
    if (pointerId === null) return;
    if (this.deps.gate.confirm(pointerId, at) !== "draw" || !event) return;
    this.beginStroke(event);
  }

  /**
   * A raw pointer update: the coalesced events *and* the dispatched one.
   *
   * The spec's coalesced list always ends with the dispatched event's own
   * sample, but not always at the same sub-pixel position or the same
   * `timeStamp` (WebView2 differs in both). So a non-empty list is the whole
   * update and its last row takes the dispatched flag; the dispatched event
   * is added on its own only when there is no list (Safari). Kept twice,
   * every sample is a 1–2 unit zig-zag pair and the stroke wobbles.
   */
  pointerRawUpdate(event: PenPointerEvent): void {
    // A deferred touch sends nothing, but its newest move is what the timer measures.
    if (this.pointerId === null && event.pointerId === this.deferredId) {
      this.newest = event;
      return;
    }
    if (this.pointerId === null || event.pointerId !== this.pointerId) return;
    // A gesture whose first point has not landed yet is still waiting to begin.
    if (!this.active) {
      this.beginStroke(event);
      return;
    }
    this.newest = event;
    const coalesced = safeEvents(event.getCoalescedEvents?.bind(event));
    const last = coalesced[coalesced.length - 1];
    const rows: RawRow[] = coalesced.map((sample) =>
      this.rawRow(sample, sample === last ? CAPTURE_FLAG_DISPATCHED : 0),
    );
    if (last === undefined) rows.push(this.rawRow(event, CAPTURE_FLAG_DISPATCHED));
    this.postBatch(rows, event);

    // Prediction is for the fallback path only: while the OS is drawing the wet
    // tail, predicting as well forks the stroke (§6.2.6, D11). Predicted samples
    // are flushed on their own so the worker can tell them from real ones and
    // replace the tail rather than commit it.
    if (this.predicts) {
      const predicted = predictedWithin(
        safeEvents(event.getPredictedEvents?.bind(event)),
        event,
        this.deps.predictionMs?.() ?? 0,
      );
      if (predicted.length > 0) {
        // The real samples pending in the writer go out first, as their own
        // message. A flush carries everything in the buffer under one flag, so
        // flushing them together with the predicted tail would mark the real
        // samples predicted too — and the worker discards a predicted tail when
        // the next samples arrive, so most of the stroke would be lost, leaving
        // only whatever the per-frame flush happened to send: a polyline of the
        // few survivors.
        this.deps.writer.flush("samples", this.header!);
        // The stream saves the filter before the predicted run and restores it
        // after, so predictions never move the filter the next real samples use.
        this.postBatch(predicted.map((sample) => this.rawRow(sample, CAPTURE_FLAG_PREDICTED)));
        this.deps.writer.flush("samples", this.header!, true);
      }
    }
  }

  /**
   * The pointer came up: hand the stroke to the worker.
   *
   * The up event is not a sample. It repeats the last move's position with a
   * later time and, with the nib off the glass, zero pressure, so taking it
   * would pull the filtered end onto it and drop the taper to nothing: the end
   * would move as the pen lifts. tldraw likewise completes the stroke on
   * pointer-up without adding a point.
   *
   * The one exception is an up that cuts the stroke at a sheet edge: the next
   * piece begins exactly on the crossing, so this piece must end exactly there.
   * The filter lags the pen, so it is reset first and the crossing goes in raw.
   */
  pointerUp(event: PenPointerEvent): void {
    if (this.active && event.pointerId === this.pointerId) {
      if (event.endsOnEdge) {
        this.deps.stream.resetFilter();
        this.postBatch([this.rawRow(event, CAPTURE_FLAG_FIRST | CAPTURE_FLAG_DISPATCHED)], event);
      }
      const header = this.header!;
      this.deps.writer.flush("stroke-end", header);
      this.clear();
    }
    // The gate's claim is released whether or not a stroke was running: a
    // pointer that was cancelled before its first sample landed, or that never
    // began a stroke, must not keep every later pen out.
    if (this.deferredId === event.pointerId) this.deferredId = null;
    this.deps.gate.end(event.pointerId);
  }

  /** The worker acknowledged the stroke: the screen may re-render now. */
  committed(
    header: InkStrokeHeader,
    points: Float32Array,
    pressures: Uint8Array,
  ): void {
    this.deps.onStrokeEnd?.(header, points, pressures);
  }

  /**
   * End the stroke in progress and keep it, as a lift does, without touching
   * the pointer's gate. For teardown: the stroke must reach the worker before
   * the host's last save is posted. True when a stroke was ended.
   */
  endStroke(): boolean {
    if (!this.active || !this.header) return false;
    this.deps.writer.flush("stroke-end", this.header);
    this.clear();
    return true;
  }

  /** Discard the stroke in progress, because a palm decision arrived late. */
  abort(): void {
    const header = this.header;
    this.clear();
    this.deps.stream.resetFilter();
    if (header) this.deps.writer.abort(header);
  }

  /**
   * The OS cancelled a pointer (a palm, a gesture taking over a touch). Unlike a
   * lift, the stroke is not kept: what was drawn so far is discarded, and the
   * gate's claim is released so the next pointer can draw.
   */
  cancel(pointerId: number): void {
    if (this.pointerId === pointerId) this.abort();
    if (this.deferredId === pointerId) this.deferredId = null;
    this.deps.gate.end(pointerId);
  }

  /** Once per frame: get the pending samples to the worker. */
  flush(): void {
    if (!this.header) return;
    this.deps.writer.flush("samples", this.header);
  }

  private get predicts(): boolean {
    return this.deps.predict?.() ?? false;
  }

  /** Start a stroke from an event that has earned one. */
  private beginStroke(event: PenPointerEvent): void {
    this.strokeId += 1;
    this.pointerId = event.pointerId;
    this.header = {
      strokeId: this.strokeId,
      pageIndex: this.tool.pageIndex,
      width: this.tool.width,
      tool: this.tool.tool,
      colour: this.tool.colour,
    };
    this.realSamples = 0;
    this.newest = event;
    this.deps.stream.resetFilter();
    // A first sample that does not land on the page yet (the pen came down on the
    // margin, or the sheet is not measured) must not cost the stroke. The gesture
    // stays pending on its pointer and begins on the first move that lands; a
    // gesture that never lands is released on pointer-up with no stroke sent.
    // Telling the worker to begin before a point exists would leave it waiting
    // for samples that never arrive.
    if (this.postBatch([this.rawRow(event, CAPTURE_FLAG_FIRST | CAPTURE_FLAG_DISPATCHED)], event) === 0) {
      this.header = null;
      return;
    }
    this.deps.writer.flush("stroke-begin", this.header);
  }

  private clear(): void {
    this.header = null;
    this.pointerId = null;
    this.realSamples = 0;
    this.deps.stream.forgetLast();
  }

  /**
   * One event as a flat raw row for the stream. A coalesced event of another
   * pointer is dropped here, as is a row whose pointer is not the stroke's.
   * An off-page point carries NaN coordinates, which the stream drops.
   */
  private rawRow(event: PenPointerEvent, flags: number): RawRow {
    const first = (flags & CAPTURE_FLAG_FIRST) !== 0;
    if (!first && event.pointerId !== this.pointerId) return null;
    const projected = this.deps.project(event.clientX ?? 0, event.clientY ?? 0);
    // A coalesced or predicted event is the platform's own `PointerEvent`, which
    // carries `timeStamp` rather than `t`. NaN marks each absent value; the
    // stream picks the first finite one, so no NaN reaches the filter's `dt`.
    const t = typeof event.t === "number" ? event.t : Number.NaN;
    const timeStamp =
      (event as unknown as { timeStamp?: number }).timeStamp ?? Number.NaN;
    return [
      projected?.x ?? Number.NaN,
      projected?.y ?? Number.NaN,
      event.pressure ?? 0,
      t,
      timeStamp,
      flags,
    ];
  }

  /**
   * Filter one update's rows in a single wasm call, then post what was accepted.
   * `dispatched` is the event whose sample carries the dispatched flag, handed
   * to `onLive` so a presenter may take it. Returns how many samples were accepted.
   */
  private postBatch(rows: RawRow[], dispatched?: PenPointerEvent): number {
    const header = this.header;
    if (!header) return 0;
    const kept = rows.filter((row): row is number[] => row !== null);
    if (kept.length === 0) return 0;
    const raw = new Float64Array(kept.flat());
    const scale = this.deps.filterScale?.() || 1;
    if (scale !== 1) {
      for (let at = 0; at < raw.length; at += 6) {
        raw[at] = raw[at]! * scale;
        raw[at + 1] = raw[at + 1]! * scale;
      }
    }
    const batch: CaptureBatch = this.deps.stream.consume(raw, now());

    for (let i = 0; i < batch.count; i++) {
      const at = i * 5;
      // A sample index below `count` always has a flag byte; a missing one reads as no flags.
      const flags = batch.flags[i] ?? 0;
      // Each sample index below `count` has its five fields; a missing one reads as 0.
      const sample: FilteredNibSample = {
        x: (batch.samples[at] ?? 0) / scale,
        y: (batch.samples[at + 1] ?? 0) / scale,
        pressure: batch.samples[at + 2] ?? 0,
        t: batch.samples[at + 3] ?? 0,
        velocity: (batch.samples[at + 4] ?? 0) / scale,
      };
      const predicted = (flags & CAPTURE_FLAG_PREDICTED) !== 0;
      // The trail is told where to start *before* the sample is posted, and with
      // the tool's width, the one the worker will bake into geometry. A predicted
      // sample is not where the pen has been, so the trail is not moved for it.
      if (!predicted) {
        const isDispatched = (flags & CAPTURE_FLAG_DISPATCHED) !== 0;
        this.deps.onLive?.(sample, header.width, isDispatched ? dispatched : undefined);
        this.realSamples += 1;
      }
      this.deps.writer.push(sample.x, sample.y, sample.pressure, sample.t, header);
    }
    return batch.count;
  }
}

/** The clock for a sample with no time of its own. */
function now(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

/** An event's time: `t` when the caller set one, else the platform's `timeStamp`. */
function eventTime(event: PenPointerEvent): number {
  if (typeof event.t === "number") return event.t;
  return (event as unknown as { timeStamp?: number }).timeStamp ?? Number.NaN;
}

/**
 * The predicted events no more than `ms` ahead of `dispatched`: the
 * `predictionMs` knob. 0 keeps them all; so does an unknown time. It can only
 * shorten the browser's prediction, never extend it.
 */
export function predictedWithin(
  predicted: PenPointerEvent[],
  dispatched: PenPointerEvent,
  ms: number,
): PenPointerEvent[] {
  if (!(ms > 0)) return predicted;
  const base = eventTime(dispatched);
  if (!Number.isFinite(base)) return predicted;
  return predicted.filter((sample) => {
    const time = eventTime(sample);
    return !Number.isFinite(time) || time - base <= ms;
  });
}

/** Coalesced/predicted lists are optional and may throw on a synthetic event. */
function safeEvents(
  read: (() => PenPointerEvent[]) | undefined,
): PenPointerEvent[] {
  if (!read) return [];
  try {
    const events = read();
    return Array.isArray(events) ? events : [];
  } catch {
    return [];
  }
}
