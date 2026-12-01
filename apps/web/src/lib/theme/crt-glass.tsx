"use client";

/**
 * The CRT glass around an ink canvas.
 *
 * The glass is one fixed overlay (`body::after`, brutal.css), but no DOM may
 * sit over the desynchronized ink canvas (ink-host.tsx), so the overlay is off
 * while a canvas is mounted. In its place this draws the same glass as up to
 * four fixed strips that tile the window around the canvas; the canvas itself
 * gets the lines underneath it (`.ink-canvas-dock::before`). The strips are
 * styled only under the CRT theme with scanlines on, so elsewhere they are
 * inert. With two canvases on screen it draws nothing, as before.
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

/** The window minus `hole`, as at most four non-overlapping strips; the hole is snapped outward to whole pixels. */
export function stripsAround(hole: Rect, viewWidth: number, viewHeight: number): Rect[] {
  const left = clamp(Math.floor(hole.left), viewWidth);
  const top = clamp(Math.floor(hole.top), viewHeight);
  const right = clamp(Math.ceil(hole.left + hole.width), viewWidth);
  const bottom = clamp(Math.ceil(hole.top + hole.height), viewHeight);
  if (right <= left || bottom <= top) return [{ left: 0, top: 0, width: viewWidth, height: viewHeight }];
  return [
    { left: 0, top: 0, width: viewWidth, height: top },
    { left: 0, top: bottom, width: viewWidth, height: viewHeight - bottom },
    { left: 0, top, width: left, height: bottom - top },
    { left: right, top, width: viewWidth - right, height: bottom - top },
  ].filter((strip) => strip.width > 0 && strip.height > 0);
}

export function CrtGlassAround({ target }: { target: RefObject<HTMLElement | null> }) {
  const [strips, setStrips] = useState<Rect[]>([]);

  useEffect(() => {
    const element = target.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const alone = document.querySelectorAll(".ink-canvas").length <= 1;
      setStrips(alone ? stripsAround(element.getBoundingClientRect(), window.innerWidth, window.innerHeight) : []);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    observer.observe(document.body);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, { capture: true });
    };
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
