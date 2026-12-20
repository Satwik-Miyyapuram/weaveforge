"use client";

/**
 * The CRT glass around the ink canvases.
 *
 * The glass is one fixed overlay (the `.crt-glass` canvas, crt-glass-canvas.tsx), but no DOM may
 * sit over a desynchronized ink canvas (ink-host.tsx), so the overlay is off
 * while a canvas is mounted. In its place one canvas (the first visible one)
 * draws the same glass as fixed strips that tile the window around every
 * visible canvas; under it each ink sheet carries the lines
 * (`.ink-sheet::before`). Note tabs kept alive in the background keep
 * their canvas mounted at 0x0, and the workspace kept alive behind another
 * screen keeps its canvas at full size but unseen; those are not holes. With every canvas hidden,
 * the first one draws the whole window. A canvas under an open modal that
 * does not hold it (the print preview) is covered, so it is no hole either:
 * its own lines sit under the modal. A menu, popover or tooltip open over a
 * canvas is opaque DOM in the hole, so the lines under the canvas cannot show
 * through it: the glass covers that part of the hole too (no new DOM over the
 * canvas, only over what the menu already covers). The strips are styled only under the
 * CRT theme with scanlines on, so elsewhere they are inert.
 */

import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { drawGlassSlice, glassSliceSize } from "./crt-glass-canvas";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/**
 * The window minus every hole, as non-overlapping strips: one horizontal band
 * per run between hole edges, cut around the holes in that band. Holes are
 * snapped outward to whole pixels and clipped to the window.
 */
export function stripsAround(holes: Rect[], viewWidth: number, viewHeight: number): Rect[] {
  const boxes = holes
    .map((hole) => ({
      left: clamp(Math.floor(hole.left), viewWidth),
      top: clamp(Math.floor(hole.top), viewHeight),
      right: clamp(Math.ceil(hole.left + hole.width), viewWidth),
      bottom: clamp(Math.ceil(hole.top + hole.height), viewHeight),
    }))
    .filter((box) => box.right > box.left && box.bottom > box.top);
  const edges = [...new Set([0, viewHeight, ...boxes.flatMap((box) => [box.top, box.bottom])])].sort((a, b) => a - b);
  const strips: Rect[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const top = edges[i]!;
    const height = edges[i + 1]! - top;
    const cuts = boxes.filter((box) => box.top <= top && box.bottom > top).sort((a, b) => a.left - b.left);
    let x = 0;
    for (const cut of [...cuts, { left: viewWidth, right: viewWidth }]) {
      if (cut.left > x) strips.push({ left: x, top, width: cut.left - x, height });
      x = Math.max(x, cut.right);
    }
  }
  return strips;
}

/**
 * The holes minus the parts under the floating surfaces, so the strips cover
 * those parts too. Each hole is snapped to whole pixels first.
 */
export function holesUnder(holes: Rect[], surfaces: Rect[]): Rect[] {
  return holes.flatMap((hole) => {
    const left = Math.floor(hole.left);
    const top = Math.floor(hole.top);
    const width = Math.ceil(hole.left + hole.width) - left;
    const height = Math.ceil(hole.top + hole.height) - top;
    const over = surfaces.filter(
      (s) => s.left < left + width && left < s.left + s.width && s.top < top + height && top < s.top + s.height,
    );
    if (over.length === 0) return [hole];
    // Named sides, not a spread: a DOMRect keeps them as getters, so a spread copies nothing.
    const local = over.map((s) => ({ left: s.left - left, top: s.top - top, width: s.width, height: s.height }));
    return stripsAround(local, width, height).map((piece) => ({ ...piece, left: piece.left + left, top: piece.top + top }));
  });
}

// What floats over a canvas without holding it: menus, popovers, tooltips.
const SURFACES = '[role="menu"], [role="listbox"], [role="tooltip"], [role="dialog"]:not([aria-modal="true"])';

function surfaces(): Rect[] {
  return [...document.querySelectorAll<HTMLElement>(SURFACES)]
    .map((element) => element.getBoundingClientRect())
    .filter(visible);
}

const visible = (rect: Rect) => rect.width > 0 && rect.height > 0;

/**
 * Which canvas draws the glass (the first visible one, else the first), and
 * the holes it cuts. A covered or unseen canvas counts as hidden.
 */
export function glassOwner(canvases: Rect[], covered: boolean[] = []): { owner: number; holes: Rect[] } | null {
  if (canvases.length === 0) return null;
  const open = canvases.map((rect, i) => visible(rect) && !covered[i]);
  const first = open.indexOf(true);
  return { owner: Math.max(first, 0), holes: canvases.filter((_, i) => open[i]) };
}

/** Laid out but not seen: under `visibility: hidden` or `content-visibility: hidden`. */
export const offScreen = (element: HTMLElement) => !element.checkVisibility({ visibilityProperty: true });

/** Under an open modal that does not hold it. */
function covered(element: HTMLElement) {
  const modals = document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]');
  return [...modals].some((modal) => !modal.contains(element) && modal.getClientRects().length > 0);
}

// One measurement for all mounted canvases, so exactly one of them draws.
const mounted = new Map<HTMLElement, (strips: Rect[]) => void>();
let frame = 0;
let observer: ResizeObserver | null = null;
// Modals portal into the body, so opening one adds a child there; a bar menu
// opens from a button that flips its aria-expanded; the workspace host flips
// data-shown as it is shown or hidden.
let modals: MutationObserver | null = null;

function measureAll() {
  frame = 0;
  const elements = [...mounted.keys()];
  const plan = glassOwner(
    elements.map((element) => element.getBoundingClientRect()),
    elements.map((element) => covered(element) || offScreen(element)),
  );
  elements.forEach((element, index) => {
    const strips =
      plan && index === plan.owner ? stripsAround(holesUnder(plan.holes, surfaces()), window.innerWidth, window.innerHeight) : [];
    mounted.get(element)!(strips);
  });
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(measureAll);
}

function mount(element: HTMLElement, setStrips: (strips: Rect[]) => void) {
  if (mounted.size === 0) {
    observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    modals = new MutationObserver(schedule);
    modals.observe(document.body, { childList: true });
    // A second target, since observing the body again would replace its options.
    modals.observe(document.documentElement, { subtree: true, attributeFilter: ["aria-expanded", "data-shown"] });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
  }
  mounted.set(element, setStrips);
  observer!.observe(element);
  measureAll();
}

function unmount(element: HTMLElement) {
  mounted.delete(element);
  observer?.unobserve(element);
  if (mounted.size > 0) {
    schedule();
    return;
  }
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  observer?.disconnect();
  observer = null;
  modals?.disconnect();
  modals = null;
  window.removeEventListener("resize", schedule);
  window.removeEventListener("scroll", schedule, { capture: true });
}

function isCrtGlassActive(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  return root.dataset.theme === "crt" && root.dataset.scanlines !== "off";
}

function sameRects(a: readonly Rect[], b: readonly Rect[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.left !== y.left || x.top !== y.top || x.width !== y.width || x.height !== y.height) return false;
  }
  return true;
}

export function CrtGlassAround({ target }: { target: RefObject<HTMLElement | null> }) {
  const [active, setActive] = useState<boolean>(isCrtGlassActive);
  const [strips, setStrips] = useState<Rect[]>([]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setActive(isCrtGlassActive());
    sync();
    const themeObserver = new MutationObserver(sync);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-scanlines"],
    });
    return () => themeObserver.disconnect();
  }, []);

  useEffect(() => {
    const element = target.current;
    if (!active || !element) {
      setStrips((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const update = (next: Rect[]) => setStrips((prev) => (sameRects(prev, next) ? prev : next));
    mount(element, update);
    return () => unmount(element);
  }, [active, target]);

  if (!active || strips.length === 0) return null;
  return createPortal(
    strips.map((strip) => <GlassStripCanvas key={`${strip.left},${strip.top}`} strip={strip} />),
    document.body,
  );
}

/**
 * One strip as a canvas holding its slice of the glass. A gradient here was
 * rastered at window size and grew whatever layer it squashed into (about 11 MB
 * at 1.5x); the canvas keeps an eighth-width backing like the overlay.
 */
function GlassStripCanvas({ strip }: { strip: Rect }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { left, top, width, height } = strip;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const size = glassSliceSize({ left, top, width, height }, dpr);
    canvas.width = size.width;
    canvas.height = size.height;
    const g = canvas.getContext("2d");
    if (g) drawGlassSlice(g, { left, top, width, height }, window.innerWidth, window.innerHeight, dpr);
    // A removed strip keeps its pixels until GC unless they are dropped here.
    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [left, top, width, height]);
  return <canvas ref={ref} className="crt-glass-strip" aria-hidden style={{ left, top, width, height }} />;
}
