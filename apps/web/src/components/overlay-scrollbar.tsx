"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";

export interface OverlayScrollbarProps {
  /** The scrollable DOM container being watched and controlled. */
  scrollRef: React.RefObject<HTMLElement | null> | { current: HTMLElement | null };
  /** Extra CSS classes for the scrollbar track. */
  className?: string;
  /** Milliseconds before fading out after scrolling stops (default 1200ms). */
  autoHideDelay?: number;
}

/**
 * OverlayScrollbar
 *
 * Renders a floating scrollbar thumb over a scrollable element without consuming
 * layout width (zero layout shift). It appears when scrolling or when the track is
 * hovered, stays visible during pointer dragging, and fades away when idle.
 */
export function OverlayScrollbar({
  scrollRef,
  className = "",
  autoHideDelay = 1200,
}: OverlayScrollbarProps) {
  const [hasOverflow, setHasOverflow] = useState(() => {
    const el = scrollRef.current;
    return el ? el.scrollHeight > el.clientHeight + 1 : false;
  });
  const [isVisible, setIsVisible] = useState(false);
  const isVisibleRef = useRef(false);
  isVisibleRef.current = isVisible;
  const [isHovered, setIsHovered] = useState(false);
  // The hide timer reads hover from a ref: a captured value is stale by the
  // time the pointer leaves, and a dependency would re-run the scroll effect.
  const isHoveredRef = useRef(false);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDraggingRef = useRef(false);
  const dragStartYRef = useRef(0);
  const dragStartScrollTopRef = useRef(0);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    hideTimerRef.current = setTimeout(() => {
      if (!isDraggingRef.current && !isHoveredRef.current) {
        setIsVisible(false);
      }
    }, autoHideDelay);
  }, [autoHideDelay, clearHideTimer]);

  const updateThumb = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    const { scrollTop, scrollHeight, clientHeight } = el;
    const overflow = scrollHeight > clientHeight + 1;
    setHasOverflow(overflow);

    const thumb = thumbRef.current;
    if (!thumb || !overflow) return;

    // The track can be shorter than the scroller: the window's starts under the title bar.
    const trackH = trackRef.current?.clientHeight || clientHeight;
    const minThumbH = 32;
    const thumbH = Math.max(minThumbH, Math.round((clientHeight / scrollHeight) * trackH));
    const maxScroll = scrollHeight - clientHeight;
    const scrollRatio = maxScroll > 0 ? scrollTop / maxScroll : 0;
    const maxThumbTop = trackH - thumbH;
    const thumbTop = Math.round(scrollRatio * maxThumbTop);

    if (thumb && "style" in thumb && thumb.style) {
      thumb.style.height = `${thumbH}px`;
      thumb.style.transform = `translateY(${thumbTop}px)`;
    }
  }, [scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    // Reading scrollHeight forces layout, so a page render measures once per frame, not once per commit.
    let frame: number | null = null;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16) as unknown as number;
    const caf = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (id: number) => clearTimeout(id);
    const scheduleUpdate = () => {
      if (frame !== null) return;
      frame = raf(() => {
        frame = null;
        updateThumb();
      });
    };

    const onScroll = () => {
      scheduleUpdate();
      if (!isVisibleRef.current) {
        isVisibleRef.current = true;
        setIsVisible(true);
      }
      scheduleHide();
    };

    // Hovering the content does not pin the thumb: it shows on scroll and
    // fades when idle, and only hovering the track itself keeps it up. Pinning
    // it for the whole pane meant a pen resting over the page never let it go.
    // The document's scroll events fire on the window, not on `<html>`.
    const scrollTarget: EventTarget =
      typeof document !== "undefined" && el === document.documentElement ? window : el;
    scrollTarget.addEventListener("scroll", onScroll, { passive: true });

    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(el);

    const isRoot = typeof document !== "undefined" && el === document.documentElement;
    let contentObserver: MutationObserver | null = null;
    if (isRoot && document.body) {
      resizeObserver.observe(document.body);
    } else if (!isRoot) {
      const observed = new Set<Element>();
      const syncChildren = () => {
        const next = new Set(el.children ? Array.from(el.children) : []);
        for (const child of observed) {
          if (!next.has(child)) {
            resizeObserver.unobserve(child);
            observed.delete(child);
          }
        }
        for (const child of next) {
          if (!observed.has(child)) {
            resizeObserver.observe(child);
            observed.add(child);
          }
        }
      };
      syncChildren();
      contentObserver = new MutationObserver(() => {
        syncChildren();
        scheduleUpdate();
      });
      contentObserver.observe(el, { childList: true });
    }

    updateThumb();

    return () => {
      if (frame !== null) caf(frame);
      clearHideTimer();
      scrollTarget.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
      contentObserver?.disconnect();
    };
  }, [scrollRef, updateThumb, scheduleHide, clearHideTimer]);

  const onThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "touch") return;
    e.preventDefault();
    e.stopPropagation();

    const el = scrollRef.current;
    if (!el) return;

    isDraggingRef.current = true;
    dragStartYRef.current = e.clientY;
    dragStartScrollTopRef.current = el.scrollTop;

    clearHideTimer();
    setIsVisible(true);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore in environments where pointer capture isn't supported
    }
  };

  const onThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    const el = scrollRef.current;
    const thumb = thumbRef.current;
    if (!el || !thumb) return;

    const deltaY = e.clientY - dragStartYRef.current;
    const clientHeight = el.clientHeight;
    const scrollHeight = el.scrollHeight;
    const trackH = trackRef.current?.clientHeight || clientHeight;
    const minThumbH = 32;
    const thumbH = Math.max(minThumbH, Math.round((clientHeight / scrollHeight) * trackH));
    const maxThumbTop = trackH - thumbH;
    const maxScroll = scrollHeight - clientHeight;

    if (maxThumbTop > 0) {
      const scrollDelta = (deltaY / maxThumbTop) * maxScroll;
      el.scrollTop = dragStartScrollTopRef.current + scrollDelta;
    }
  };

  const onThumbPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    scheduleHide();
  };

  const onTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches) return;
    // If click is on the thumb itself, ignore
    if (e.target === thumbRef.current) return;
    const el = scrollRef.current;
    const track = trackRef.current;
    if (!el || !track) return;

    const trackRect = track.getBoundingClientRect();
    const clickY = e.clientY - trackRect.top;
    const clientHeight = el.clientHeight;
    const scrollHeight = el.scrollHeight;
    const maxScroll = scrollHeight - clientHeight;

    const targetRatio = clickY / trackRect.height;
    el.scrollTo({
      top: targetRatio * maxScroll,
      behavior: "smooth",
    });
  };

  if (!hasOverflow) {
    return null;
  }

  const visibleClass = isVisible || isHovered ? "is-visible" : "";

  return (
    <div
      ref={trackRef}
      className={`overlay-scrollbar-track ${visibleClass} ${className}`.trim()}
      onClick={onTrackClick}
      onPointerEnter={() => {
        isHoveredRef.current = true;
        setIsHovered(true);
        setIsVisible(true);
        clearHideTimer();
      }}
      onPointerLeave={() => {
        isHoveredRef.current = false;
        setIsHovered(false);
        scheduleHide();
      }}
      aria-hidden="true"
    >
      <div
        ref={thumbRef}
        className="overlay-scrollbar-thumb"
        onPointerDown={onThumbPointerDown}
        onPointerMove={onThumbPointerMove}
        onPointerUp={onThumbPointerUp}
        onPointerCancel={onThumbPointerUp}
      />
    </div>
  );
}
