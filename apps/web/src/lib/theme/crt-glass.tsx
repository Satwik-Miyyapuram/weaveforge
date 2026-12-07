"use client";

/**
 * The CRT glass around the ink canvases.
 *
 * The glass is one fixed overlay (`body::after`, brutal.css), but no DOM may
 * sit over a desynchronized ink canvas (ink-host.tsx), so the overlay is off
 * while a canvas is mounted. In its place one canvas (the first visible one)
 * draws the same glass as fixed strips that tile the window around every
 * visible canvas; each canvas gets the lines underneath it
 * (`.ink-canvas-dock::before`). Note tabs kept alive in the background keep
 * their canvas mounted at 0x0; those are not holes. With every canvas hidden,
 * the first one draws the whole window. A canvas under an open modal that
 * does not hold it (the print preview) is covered, so it is no hole either:
 * its own lines sit under the modal. The strips are styled only under the
 * CRT theme with scanlines on, so elsewhere they are inert.
 */

import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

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

const visible = (rect: Rect) => rect.width > 0 && rect.height > 0;

/**
 * Which canvas draws the glass (the first visible one, else the first), and
 * the holes it cuts. A covered canvas counts as hidden.
 */
export function glassOwner(canvases: Rect[], covered: boolean[] = []): { owner: number; holes: Rect[] } | null {
  if (canvases.length === 0) return null;
  const open = canvases.map((rect, i) => visible(rect) && !covered[i]);
  const first = open.indexOf(true);
  return { owner: Math.max(first, 0), holes: canvases.filter((_, i) => open[i]) };
}

/** Under an open modal that does not hold it. */
function covered(element: HTMLElement) {
  const modals = document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]');
  return [...modals].some((modal) => !modal.contains(element) && modal.getClientRects().length > 0);
}

// One measurement for all mounted canvases, so exactly one of them draws.
const mounted = new Map<HTMLElement, (strips: Rect[]) => void>();
let frame = 0;
let observer: ResizeObserver | null = null;
// Modals portal into the body, so opening one adds a child there.
let modals: MutationObserver | null = null;

function measureAll() {
  frame = 0;
  const elements = [...mounted.keys()];
  const plan = glassOwner(
    elements.map((element) => element.getBoundingClientRect()),
    elements.map(covered),
  );
  elements.forEach((element, index) => {
    const strips = plan && index === plan.owner ? stripsAround(plan.holes, window.innerWidth, window.innerHeight) : [];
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

export function CrtGlassAround({ target }: { target: RefObject<HTMLElement | null> }) {
  const [strips, setStrips] = useState<Rect[]>([]);

  useEffect(() => {
    const element = target.current;
    if (!element) return;
    mount(element, setStrips);
    return () => unmount(element);
  }, [target]);

  if (strips.length === 0) return null;
  return createPortal(
    strips.map((strip) => (
      <div
        key={`${strip.left},${strip.top}`}
        className="crt-glass-strip"
        aria-hidden
        style={{
          left: strip.left,
          top: strip.top,
          width: strip.width,
          height: strip.height,
          // Line the strip's slice of the glass up with the window, so the strips read as one sheet.
          backgroundPosition: `${-strip.left}px ${-strip.top}px`,
        }}
      />
    )),
    document.body,
  );
}
