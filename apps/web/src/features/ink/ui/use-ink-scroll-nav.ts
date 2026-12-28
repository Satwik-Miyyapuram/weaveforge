"use client";

/**
 * The ink scroller's navigation, the way a notebook app scrolls: native wheel,
 * ⌘/Ctrl+wheel zoom about the pointer, PgUp/PgDn/Home/End, and a mouse pan on
 * the middle button or Space+drag. Shared by the editor's rail and the ink reader.
 * Keys and Space go to one view only, the one last pressed or focused
 * (`ink-nav-owner`), so two views on show do not scroll together.
 */

import { useCallback, useEffect, useRef } from "react";

import { readyCore, typedCore } from "@/lib/rust-core";
import { useScreenActive } from "@/lib/hooks/use-screen-active";

import { claimInkNav, ownsInkNav, releaseInkNav } from "./ink-nav-owner";
import {
  anchoredScroll,
  isPanStart,
  keyScrollTarget,
  type ScrollPoint,
  type ScrollSnapshot,
} from "./ink-scroll-nav";

export function useInkScrollNav(
  scrollRef: { current: HTMLDivElement | null },
  setZoom: (next: (value: number) => number) => void,
): void {
  const active = useScreenActive();
  const spaceHeldRef = useRef<boolean>(false);

  // Zoom about the pointer. Registered once on mount, as the scroller is measured once.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let before: ScrollSnapshot | null = null;
    let pointer: ScrollPoint = { x: 0, y: 0 };
    let tries = 0;
    let frame = 0;
    // Waits for React to commit the new zoom, then keeps the pointer's content still.
    const apply = () => {
      const start = before;
      if (!start) return;
      if (element.scrollHeight === start.scrollHeight && element.scrollWidth === start.scrollWidth && tries < 3) {
        tries++;
        frame = requestAnimationFrame(apply);
        return;
      }
      const next = anchoredScroll(
        start,
        { scrollHeight: element.scrollHeight, scrollWidth: element.scrollWidth },
        pointer,
      );
      element.scrollTop = next.top;
      element.scrollLeft = next.left;
      before = null;
      tries = 0;
      frame = 0;
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      let dy = event.deltaY;
      if (event.deltaMode === 1) dy *= 24;
      else if (event.deltaMode === 2) dy *= 100;
      dy = Math.max(-200, Math.min(200, dy));
      const factor = Math.exp(-dy * 0.002);
      const rect = element.getBoundingClientRect();
      pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      if (!before) {
        before = {
          scrollTop: element.scrollTop,
          scrollLeft: element.scrollLeft,
          scrollHeight: element.scrollHeight,
          scrollWidth: element.scrollWidth,
        };
      }
      setZoom((value: number) => readyCore().clampInkZoom(value * factor));
      if (!frame) frame = requestAnimationFrame(apply);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
      if (frame) cancelAnimationFrame(frame);
    };
    // The scroller is what it zooms inside; it is measured once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Page keys, and Space held as the pan modifier. Only while this screen is on show.
  useEffect(() => {
    if (!active) return;
    // A screen coming back on show takes the keys from a view on a hidden one.
    if (scrollRef.current) claimInkNav(scrollRef.current);
    const reduceMotion = () =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const onKeyDown = (event: KeyboardEvent) => {
      const element = scrollRef.current;
      if (!element || !ownsInkNav(element)) return;
      if (event.defaultPrevented || typedCore().isEditableReaderTarget(event.target)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // Space on a focused button or link still presses it.
      const onControl =
        typeof Element !== "undefined" &&
        event.target instanceof Element &&
        event.target.closest("button, a[href], select, [role='button']") !== null;
      if ((event.code === "Space" || event.key === " ") && !onControl) {
        spaceHeldRef.current = true;
        element.style.cursor = "grab";
        event.preventDefault();
        return;
      }
      const target = keyScrollTarget(event.key, {
        scrollTop: element.scrollTop,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
      });
      if (target === null) return;
      event.preventDefault();
      element.scrollTo({ top: target, behavior: reduceMotion() ? "auto" : "smooth" });
    };
    // A drag in progress shows "grabbing", which is left alone.
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") return;
      spaceHeldRef.current = false;
      const element = scrollRef.current;
      if (element && element.style.cursor === "grab") element.style.cursor = "";
    };
    const onBlur = () => {
      spaceHeldRef.current = false;
      const element = scrollRef.current;
      if (element) element.style.cursor = "";
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [active, scrollRef]);

  // The mouse pan. Capture phase, so the pan wins over the page's own pointer handling.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    let pan: { id: number; x: number; y: number } | null = null;
    claimInkNav(element);
    const claim = () => claimInkNav(element);
    const onPointerDown = (event: PointerEvent) => {
      claim();
      if (!isPanStart(event.button, event.pointerType, spaceHeldRef.current)) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        element.setPointerCapture?.(event.pointerId);
      } catch {
        // Not capturable: the pan still follows while the pointer stays over the scroller.
      }
      pan = { id: event.pointerId, x: event.clientX, y: event.clientY };
      element.style.cursor = "grabbing";
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!pan || event.pointerId !== pan.id) return;
      event.preventDefault();
      event.stopPropagation();
      element.scrollTop -= event.clientY - pan.y;
      element.scrollLeft -= event.clientX - pan.x;
      pan.x = event.clientX;
      pan.y = event.clientY;
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (!pan || event.pointerId !== pan.id) return;
      event.stopPropagation();
      try {
        element.releasePointerCapture?.(event.pointerId);
      } catch {
        // Capture was never taken; nothing to release.
      }
      pan = null;
      element.style.cursor = spaceHeldRef.current ? "grab" : "";
    };
    // Stops Windows' middle-click autoscroll from fighting the pan.
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };
    element.addEventListener("pointerdown", onPointerDown, { capture: true });
    element.addEventListener("pointermove", onPointerMove, { capture: true });
    element.addEventListener("pointerup", onPointerEnd, { capture: true });
    element.addEventListener("pointercancel", onPointerEnd, { capture: true });
    element.addEventListener("mousedown", onMouseDown, { capture: true });
    element.addEventListener("focusin", claim);
    return () => {
      releaseInkNav(element);
      element.removeEventListener("focusin", claim);
      element.removeEventListener("pointerdown", onPointerDown, { capture: true });
      element.removeEventListener("pointermove", onPointerMove, { capture: true });
      element.removeEventListener("pointerup", onPointerEnd, { capture: true });
      element.removeEventListener("pointercancel", onPointerEnd, { capture: true });
      element.removeEventListener("mousedown", onMouseDown, { capture: true });
    };
    // Registered once on mount, as the wheel zoom is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * Zoom to a level about the middle of the view, as the bar's buttons and presets
 * do: what is on show stays on show, as Ctrl+wheel keeps what is under the pointer.
 */
export function useCentredZoom(
  scrollRef: { current: HTMLDivElement | null },
  setZoom: (next: number) => void,
): (next: number) => void {
  const frameRef = useRef(0);
  useEffect(() => () => {
    if (frameRef.current) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    }
  }, []);

  return useCallback(
    (next: number) => {
      const element = scrollRef.current;
      if (!element) {
        setZoom(next);
        return;
      }
      if (frameRef.current) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = 0;
      }
      const before: ScrollSnapshot = {
        scrollTop: element.scrollTop,
        scrollLeft: element.scrollLeft,
        scrollHeight: element.scrollHeight,
        scrollWidth: element.scrollWidth,
      };
      const middle: ScrollPoint = { x: element.clientWidth / 2, y: element.clientHeight / 2 };
      setZoom(next);
      let tries = 0;
      // Waits for React to commit the new zoom, then keeps the middle still.
      const apply = () => {
        frameRef.current = 0;
        if (element.scrollHeight === before.scrollHeight && element.scrollWidth === before.scrollWidth && tries < 3) {
          tries++;
          frameRef.current = requestAnimationFrame(apply);
          return;
        }
        const to = anchoredScroll(before, { scrollHeight: element.scrollHeight, scrollWidth: element.scrollWidth }, middle);
        element.scrollTop = to.top;
        element.scrollLeft = to.left;
      };
      frameRef.current = requestAnimationFrame(apply);
    },
    [scrollRef, setZoom],
  );
}
