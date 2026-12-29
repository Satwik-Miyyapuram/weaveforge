"use client";

/**
 * Pen capture: which pointer may draw, what the samples are, and where they go. The palm rules
 * (`InkPenGate`, plan §3) are shared with the reader so both agree on what a resting hand is.
 * The live stroke never enters React state: a 240 Hz digitiser outpaces renders, so
 * {@link PenCaptureSession} has no state setter. Filtering happens once, here, for both the
 * delegated trail and the worker (§6.2.5).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type InkColour, type InkHand } from "@weaveforge/core";

import { inkClock, recordInkLatency } from "./ink-latency";
import { inkWetDpr, readInkTuning } from "./ink-tuning";

import { CaptureStream, type FilteredNibSample } from "./parts-2";
import {
  InkSamplePool,
  InkSampleWriter,
  type InkStrokeHeader,
  type InkTransferMode,
  type InkWorkerEvent,
  type InkWorkerMessage,
} from "./capture-protocol";
import {
  InkPenGate,
  TOUCH_DEFER_MS,
  type PenGateEvent,
} from "./parts-4";
import {
  PenCaptureSession,
  PenPointerEvent,
} from "./pen-capture-session";
import {
  requestInkPresenter,
  updateTrail,
  type InkPresenterLike,
  type InkTrailStyle,
} from "./parts-1";

/** The session's names, re-exported: `use-pen-capture` is the import path consumers use. */
export {
  PenCaptureSession,
} from "./pen-capture-session";
export type {
  InkToolChoice,
  PenCaptureDeps,
  PenPointerEvent,
} from "./pen-capture-session";

/** Where the wrist guard's per-device choice lives (§3.3). Not in the note. */
export const INK_PEN_ONLY_STORAGE_KEY = "weaveforge.ink.penOnly";

/** The one slice of `localStorage` the hook reads and writes. */
export type PenOnlyStorage = Pick<Storage, "getItem" | "setItem">;

function defaultPenOnlyStorage(): PenOnlyStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The stored wrist-guard choice, `null` when this device has never made one. */
export function readStoredPenOnly(
  storage: PenOnlyStorage | null,
): boolean | null {
  try {
    const value = storage?.getItem(INK_PEN_ONLY_STORAGE_KEY);
    return value === "1" ? true : value === "0" ? false : null;
  } catch {
    return null;
  }
}

export function writeStoredPenOnly(
  storage: PenOnlyStorage | null,
  value: boolean,
): void {
  try {
    storage?.setItem(INK_PEN_ONLY_STORAGE_KEY, value ? "1" : "0");
  } catch {
    // A full or forbidden store loses the preference, not the stroke.
  }
}

/* -------------------------------------------------------------------------
 * The React side
 * ------------------------------------------------------------------------- */

/** The worker, as the hook needs it. A type, so tests can double it. */
export interface InkWorkerLike {
  postMessage(message: InkWorkerMessage, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<InkWorkerEvent>) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: MessageEvent<InkWorkerEvent>) => void,
  ): void;
  terminate(): void;
}

export interface UsePenCaptureOptions {
  /** The surface the pen draws on. Its box maps client coordinates to ink units. */
  element: () => HTMLCanvasElement | null;
  /** Client coordinates to page units in 0.1 mm, `null` off the page. */
  project: (
    clientX: number,
    clientY: number,
  ) => { x: number; y: number } | null;
  /** The surface's zoom, 1 at 100%, read per batch (`PenCaptureDeps.filterScale`). */
  filterScale?: () => number;
  /** The surface's box, read only when a touch needs the quadrant rule. */
  bounds?: () => PenGateEvent["bounds"];
  pageIndex: number;
  tool: InkStrokeHeader["tool"];
  /** Base nib width in 0.1 mm. */
  width: number;
  colour: InkColour;
  handedness?: InkHand;
  /** The newest filtered sample and its width, for a host that draws its own tail. */
  onLive?: (sample: FilteredNibSample, width: number) => void;
  /**
   * The Delegated Ink Trail (§6.2.6). Given, the hook asks for a presenter before the worker gets the
   * canvas and updates the trail per dispatched sample. Absent: prediction on, no presenter.
   */
  trail?: {
    /** The style for a live sample of `width` (0.1 mm). */
    style: (width: number) => InkTrailStyle;
    /** Injected for tests; the default reads `navigator.ink`. */
    request?: (canvas: HTMLCanvasElement) => Promise<InkPresenterLike | null>;
  };
  /** Where the wrist guard's choice is kept. `null` keeps it for the session only. */
  penOnlyStorage?: PenOnlyStorage | null;
  onStrokeEnd?: (
    header: InkStrokeHeader,
    points: Float32Array,
    pressures: Uint8Array,
  ) => void;
  /** The worker's frame counter, for the trail's "is it behind?" check. */
  onFrame?: (frame: number) => void;
  onBackend?: (backend: "webgl2" | "canvas2d" | "none") => void;
  /** Every worker event, after the hook has taken what it needs; the host owns page concerns. */
  onEvent?: (event: InkWorkerEvent) => void;
  /**
   * The pen came near the screen: fired on every pen pointer-down (hover is not reported), since the
   * tool may change between strokes. See `toolOnPenApproach`, which is idempotent.
   */
  onPenApproach?: () => void;
  /**
   * Whether something else is drawing the wet tail. Prediction is on **only**
   * when neither this nor the hook's own presenter is (§6.2.6).
   */
  delegating?: () => boolean;
  /** Ignore stylus pressure on wet ink (PDF reader flat-width marks). */
  flatPressure?: boolean;
  /** Where the worker comes from. Injected so tests need no bundler. */
  createWorker?: () => InkWorkerLike;
  /** Where the canvas is transferred. Injected for the same reason. */
  transferCanvas?: (canvas: HTMLCanvasElement) => OffscreenCanvas;
}

export interface PenCaptureHandle {
  /** True once a stylus has been seen: the wrist guard's default, and scrolling. */
  penSeen: boolean;
  /** Layer three: whether touch may draw at all. */
  penOnly: boolean;
  setPenOnly: (value: boolean) => void;
  /** The worker's backend, `null` until it has said. */
  backend: "webgl2" | "canvas2d" | "none" | null;
  /** Whether the OS is drawing the wet tail: a presenter was granted. */
  delegating: boolean;
  /** Native pointer handlers for the canvas element. */
  handlers: {
    onPointerDown: (event: React.PointerEvent<HTMLCanvasElement>) => void;
    onPointerMove: (event: React.PointerEvent<HTMLCanvasElement>) => void;
    onPointerUp: (event: React.PointerEvent<HTMLCanvasElement>) => void;
    onPointerCancel: (event: React.PointerEvent<HTMLCanvasElement>) => void;
  };
  /** The session, for a screen that wants to ask it anything. */
  session: PenCaptureSession;
  /** Post a message to the worker: the one door for everything the page needs from it. */
  send: (message: InkWorkerMessage, transfer?: Transferable[]) => void;
}

/**
 * The pen path, as a hook: it owns a worker and canvas that must be torn down. No `setState` from
 * pointer events; the frame counter goes to `onFrame` only (as state it re-rendered every frame).
 */
export function usePenCapture(options: UsePenCaptureOptions): PenCaptureHandle {
  const callbacksRef = useRef(options);
  callbacksRef.current = options;
  const elementRef = useRef(options.element);
  elementRef.current = options.element;

  const [penSeen, setPenSeen] = useState(false);
  const [penOnly, setPenOnlyState] = useState(false);
  const [backend, setBackend] = useState<PenCaptureHandle["backend"]>(null);
  const [delegating, setDelegating] = useState(false);
  const presenterRef = useRef<InkPresenterLike | null>(null);
  // Whether the worker's context was created for the delegated path. Decided
  // once and never revisited: a presenter that later refuses an event is
  // dropped, but the context is still `desynchronized: false`, so prediction
  // stays off (§6.2.6).
  const delegatedContextRef = useRef(false);
  const storageRef = useRef<PenOnlyStorage | null | undefined>(undefined);
  if (storageRef.current === undefined) {
    storageRef.current =
      options.penOnlyStorage === undefined
        ? defaultPenOnlyStorage()
        : options.penOnlyStorage;
  }

  const workerRef = useRef<InkWorkerLike | null>(null);
  // Built once: `useRef(new X())` would build and drop a new X every render.
  const [gateRef] = useState(() => ({
    current: new InkPenGate({ handedness: options.handedness ?? "right" }),
  }));
  const [filterRef] = useState(() => ({ current: new CaptureStream() }));
  const [poolRef] = useState(() => ({ current: new InkSamplePool({ capacity: 4 }) }));
  const deferTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Messages sent before the worker exists. The presenter is awaited first (§6.2.6), so mount messages
   * (`load-page`, `viewport`, `resize`) are queued rather than lost.
   */
  const pendingRef = useRef<
    { message: InkWorkerMessage; transfer: Transferable[] }[]
  >([]);
  const post = useCallback(
    (message: InkWorkerMessage, transfer: Transferable[] = []) => {
      const worker = workerRef.current;
      if (worker) worker.postMessage(message, transfer);
      else pendingRef.current.push({ message, transfer });
    },
    [],
  );

  const sessionRef = useRef<PenCaptureSession | null>(null);
  if (!sessionRef.current) {
    const writer = new InkSampleWriter({
      pool: poolRef.current,
      mode: transferMode(),
      // Each batch is stamped so the worker can say how old it was when drawn.
      post: (message, transfer) =>
        post(
          message.type === "stroke-begin"
            ? // The stroke's tuning rides its begin, so a knob applies from the next stroke.
              { ...message, sentAt: inkClock(), tuning: readInkTuning() }
            : message.type === "samples"
              ? { ...message, sentAt: inkClock() }
              : message,
          transfer ?? [],
        ),
    });
    sessionRef.current = new PenCaptureSession({
      gate: gateRef.current,
      stream: filterRef.current,
      writer,
      project: (x, y) => callbacksRef.current.project(x, y),
      filterScale: () => callbacksRef.current.filterScale?.() ?? 1,
      onLive: (sample, width, event) => {
        // The trail is moved in the handler, before the sample is posted, with
        // the same width the worker bakes in. A presenter that refuses the event
        // is dropped: from then on the worker draws the tail, still unpredicted
        // because the context was created for the delegated path.
        const presenter = presenterRef.current;
        const trail = callbacksRef.current.trail;
        if (presenter && trail && event?.native) {
          if (!updateTrail(presenter, event.native, trail.style(width))) {
            presenterRef.current = null;
          }
        }
        callbacksRef.current.onLive?.(sample, width);
      },
      onStrokeEnd: (header, points, pressures) =>
        callbacksRef.current.onStrokeEnd?.(header, points, pressures),
      predict: () =>
        readInkTuning().drawPredicted &&
        presenterRef.current === null &&
        !delegatedContextRef.current &&
        !(callbacksRef.current.delegating?.() ?? false),
      predictionMs: () => readInkTuning().predictionMs,
    });
  }

  /** The gate event for a React pointer event. Bounds only where a rule needs them. */
  const toGateEvent = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>): PenPointerEvent => {
      const native = event.nativeEvent as unknown as PenPointerEvent;
      const touch = event.pointerType === "touch";
      // A move cut at a sheet edge brings its own samples (§ink-edge-join).
      const samples = (event as { edgeSamples?: PenPointerEvent[] }).edgeSamples;
      return {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        pressure: event.pressure,
        width: native.width,
        height: native.height,
        clientX: event.clientX,
        clientY: event.clientY,
        bounds: touch ? callbacksRef.current.bounds?.() : undefined,
        t: event.timeStamp,
        native: event.nativeEvent,
        getCoalescedEvents: samples ? () => samples : native.getCoalescedEvents?.bind(native),
        getPredictedEvents: samples ? () => [] : native.getPredictedEvents?.bind(native),
        endsOnEdge: (event as { endsOnEdge?: boolean }).endsOnEdge,
      };
    },
    [],
  );

  /** Bring the worker up and hand it the canvas. */
  useEffect(() => {
    const canvas = elementRef.current();
    if (!canvas) return;
    let disposed = false;
    let dispose: (() => void) | null = null;

    /** Everything after the presenter question is answered. */
    const start = (presenter: InkPresenterLike | null) => {
      if (disposed) return;
      presenterRef.current = presenter;
      delegatedContextRef.current = presenter !== null;
      setDelegating(presenter !== null);
      const create =
        callbacksRef.current.createWorker ??
        (() =>
          new Worker(
            new URL("../worker/ink-worker.ts", import.meta.url),
          ) as unknown as InkWorkerLike);
      const worker = create();
      workerRef.current = worker;

      const onMessage = (event: MessageEvent<InkWorkerEvent>) => {
        const message = event.data;
        switch (message.type) {
          case "ready":
            setBackend(message.backend);
            callbacksRef.current.onBackend?.(message.backend);
            break;
          case "frame":
            if (message.inputToDrawMs !== undefined) recordInkLatency(message.inputToDrawMs);
            callbacksRef.current.onFrame?.(message.frame);
            break;
          case "stroke-committed":
            sessionRef.current?.committed(
              message.header,
              message.points,
              message.pressures,
            );
            break;
          case "samples-returned":
            for (const buffer of message.buffers)
              poolRef.current.release(buffer);
            break;
          case "error":
            // The pen must keep working when the worker cannot draw: a lost
            // renderer is a degraded note, not a lost one.
            setBackend("none");
            break;
        }
        callbacksRef.current.onEvent?.(message);
      };
      worker.addEventListener("message", onMessage);

      const transfer =
        callbacksRef.current.transferCanvas ??
        ((target: HTMLCanvasElement) => target.transferControlToOffscreen());
      let offscreen: OffscreenCanvas | null = null;
      try {
        offscreen = transfer(canvas);
      } catch {
        // A canvas can only be transferred once, and one without
        // `transferControlToOffscreen` cannot be transferred at all. The worker
        // then runs headless and the host paints through the fallback renderer.
        offscreen = null;
      }
      const box = canvas.getBoundingClientRect();
      const tuning = readInkTuning();
      worker.postMessage(
        {
          type: "init",
          canvas: offscreen,
          width: Math.max(1, Math.round(box.width)),
          height: Math.max(1, Math.round(box.height)),
          dpr: inkWetDpr(tuning.wetDpr, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1),
          // The worker only returns buffers it was given by transfer; in clone mode
          // the memory never left this thread and returning it would pool an array
          // that is still in use here.
          mode: transferMode(),
          // The sidecar is deflate-raw'd where the platform can; the worker falls
          // back to identity where it cannot, and the chunk says which it was.
          codec: "deflate-raw",
          // Immutable once the context exists, so it is decided here (§6.2.6).
          delegating: presenter !== null,
          ...(callbacksRef.current.flatPressure ? { flatPressure: true } : {}),
        },
        offscreen ? [offscreen] : [],
      );
      // Everything the host said while the worker did not exist, in order.
      const pending = pendingRef.current;
      pendingRef.current = [];
      for (const entry of pending)
        worker.postMessage(entry.message, entry.transfer);

      dispose = () => {
        // Not terminated on the spot: the host flushes its pending save just
        // before this runs, and that save is still being encoded over there.
        // The listener stays so the `page-saved` it produces still lands; the
        // worker closes itself after it, and is terminated here as a backstop.
        worker.postMessage({ type: "dispose" });
        const backstop = setTimeout(() => {
          worker.terminate();
          // It never said so itself; whatever still waits on it must hear it.
          callbacksRef.current.onEvent?.({ type: "disposed" });
        }, 5000);
        worker.addEventListener("message", (event: MessageEvent<InkWorkerEvent>) => {
          if (event.data.type !== "disposed") return;
          clearTimeout(backstop);
          worker.removeEventListener("message", onMessage);
          worker.terminate();
        });
        workerRef.current = null;
        presenterRef.current = null;
        pendingRef.current = [];
        // Whatever the pool still holds is ours alone now; the worker's copies
        // went with it. Nothing keeps the free list's buffers alive after this.
        poolRef.current.clear();
      };
    };

    // The presenter is asked for first because its answer picks the canvas's
    // context attributes; without a trail option the worker starts at once.
    const begin = () => {
      const trail = callbacksRef.current.trail;
      const tuning = readInkTuning();
      if (trail && tuning.osInkTrail) {
        const request =
          trail.request ??
          ((area: Element) => requestInkPresenter(area, undefined, tuning.presenterTimeoutMs));
        void request(canvas).then(start, () =>
          start(null),
        );
      } else {
        start(null);
      }
    };

    // A page in a hidden tab has no box. The workspace keeps hidden tabs
    // mounted, so starting there would hold a worker and a WebGL context for
    // a page nobody sees; it starts when the canvas is first laid out instead.
    // What the host sends meanwhile waits in `pendingRef`.
    const hasBox = () => {
      const box = canvas.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    let observer: ResizeObserver | null = null;
    if (hasBox() || typeof ResizeObserver === "undefined") {
      begin();
    } else {
      observer = new ResizeObserver(() => {
        if (!hasBox()) return;
        observer?.disconnect();
        observer = null;
        begin();
      });
      observer.observe(canvas);
    }

    return () => {
      disposed = true;
      observer?.disconnect();
      dispose?.();
    };
    // One worker per canvas, deliberately: re-creating it would throw away the
    // committed geometry. Everything it needs is read through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * The frame pump: batches reach the worker once per frame, and only while a stroke is in progress
   * (an always-on loop kept an idle workspace at 60 fps, M04).
   */
  const pumpFrame = useRef(0);
  const startPump = useCallback(() => {
    if (pumpFrame.current || !sessionRef.current?.active) return;
    const tick = () => {
      const session = sessionRef.current;
      session?.flush();
      pumpFrame.current = session?.active
        ? window.requestAnimationFrame(tick)
        : 0;
    };
    pumpFrame.current = window.requestAnimationFrame(tick);
  }, []);
  useEffect(
    () => () => {
      window.cancelAnimationFrame(pumpFrame.current);
      pumpFrame.current = 0;
    },
    [],
  );

  useEffect(
    () => () => {
      if (deferTimer.current) clearTimeout(deferTimer.current);
    },
    [],
  );

  /**
   * Layer three's default: the guard goes up on the first pen, unless this
   * device has already said otherwise. Stored, so a remounted page or a reopened
   * note does not hand the finger back to drawing until the pen lands again.
   */
  const guardForPen = useCallback(() => {
    setPenSeen(true);
    if (gateRef.current.penOnly) return;
    if (readStoredPenOnly(storageRef.current ?? null) !== null) return;
    gateRef.current.penOnly = true;
    setPenOnlyState(true);
    writeStoredPenOnly(storageRef.current ?? null, true);
  }, [gateRef, setPenSeen, setPenOnlyState]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const session = sessionRef.current!;
      session.setTool({
        width: callbacksRef.current.width,
        tool: callbacksRef.current.tool,
        colour: callbacksRef.current.colour,
        pageIndex: callbacksRef.current.pageIndex,
      });
      const gateEvent = toGateEvent(event);
      const claim = session.pointerDown(gateEvent);
      startPump();

      if (event.pointerType === "pen") {
        // Fired on every pen pointer-down: the tool may have left pen mode between strokes. Idempotent.
        callbacksRef.current.onPenApproach?.();
        guardForPen();
      }

      if (claim.decision === "draw") {
        // Without this Chromium on Windows treats a pen-down as the start of a
        // platform gesture, revokes the capture a few pixels in and sends
        // `pointercancel`; the stroke then dies with one or two samples.
        event.preventDefault();
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          // A synthetic or already-released pointer has no capture to take; the
          // stroke has begun regardless.
        }
        return;
      }
      if (claim.decision !== "defer") return;

      // Rule five: give the touch 120 ms to move, and let the browser scroll
      // until it does — no capture, no `preventDefault`.
      if (deferTimer.current) clearTimeout(deferTimer.current);
      const pointerId = event.pointerId;
      const canvas = event.currentTarget;
      deferTimer.current = setTimeout(() => {
        deferTimer.current = null;
        const newest = session.newestEvent;
        const at = newest
          ? { x: newest.clientX ?? 0, y: newest.clientY ?? 0 }
          : null;
        session.confirmTouch(at, newest);
        startPump();
        if (session.active && canvas.isConnected) {
          try {
            canvas.setPointerCapture?.(pointerId);
          } catch {
            // As above: capture is a nicety, the stroke is not.
          }
        }
      }, TOUCH_DEFER_MS);
    },
    [toGateEvent, guardForPen, startPump],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const session = sessionRef.current!;
      // A deferred touch keeps its default so the browser can still scroll.
      if (session.active) event.preventDefault();
      // A hovering pen is a pen: the finger scrolls before the nib ever lands.
      if (event.pointerType === "pen" && !gateRef.current.hasSeenPen) {
        gateRef.current.notePenSeen(event.timeStamp);
        guardForPen();
      }
      session.pointerRawUpdate(toGateEvent(event));
    },
    [toGateEvent, guardForPen, gateRef],
  );

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (deferTimer.current) {
        clearTimeout(deferTimer.current);
        deferTimer.current = null;
      }
      const session = sessionRef.current!;
      if (session.active) event.preventDefault();
      session.pointerUp(toGateEvent(event));
    },
    [toGateEvent],
  );

  const onPointerCancel = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (deferTimer.current) {
        clearTimeout(deferTimer.current);
        deferTimer.current = null;
      }
      sessionRef.current!.cancel(event.pointerId);
    },
    [],
  );

  const setPenOnly = useCallback((value: boolean) => {
    gateRef.current.penOnly = value;
    setPenOnlyState(value);
    writeStoredPenOnly(storageRef.current ?? null, value);
  }, [gateRef, setPenOnlyState]);

  // The stored choice is applied after mount: the server has no storage, and
  // deciding during render would ship a guard that flips on hydration.
  useEffect(() => {
    const stored = readStoredPenOnly(storageRef.current ?? null);
    if (stored !== null) {
      gateRef.current.penOnly = stored;
      setPenOnlyState(stored);
    }
  }, [gateRef]);

  // Handedness is the note's, and a note can change hands mid-session.
  useEffect(() => {
    gateRef.current.handedness = options.handedness ?? "right";
  }, [gateRef, options.handedness]);

  const handlers = useMemo(
    () => ({ onPointerDown, onPointerMove, onPointerUp, onPointerCancel }),
    [onPointerDown, onPointerMove, onPointerUp, onPointerCancel],
  );

  const send = post;

  return {
    penSeen,
    penOnly,
    setPenOnly,
    backend,
    delegating,
    handlers,
    session: sessionRef.current!,
    send,
  };
}

/**
 * Which copy discipline the samples use: transfer through the pool (no `SharedArrayBuffer`: needs
 * COOP/COEP, §6.2.13), or clone where typed arrays are not transferable.
 */
export function transferMode(): InkTransferMode {
  return typeof structuredClone === "function" ? "transfer" : "clone";
}
