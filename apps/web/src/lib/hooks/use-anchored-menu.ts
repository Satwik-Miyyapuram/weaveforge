"use client";

import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from "react";

export interface MenuRect {
  left: number;
  width: number;
  /** Set when the menu opens downward. */
  top?: number;
  /** Set when it opens upward, measured from the viewport bottom. */
  bottom?: number;
  /** Set only when the room to the window edge is less than the menu's own cap. */
  maxHeight?: number;
}

const MARGIN = 8;

interface Box {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

function px(value: string | undefined): number {
  if (!value || !value.endsWith("px")) return 0;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The trigger's box at rest. Themes press or lift an open trigger with CSS
 * `translate`, which getBoundingClientRect includes; removing it keeps the menu
 * lined up with the trigger's edge in every theme. Shadows are not in the box.
 */
export function restingBox(r: Box, translate: string | undefined): Box {
  const [x, y] = (translate ?? "").trim().split(/\s+/);
  const dx = px(x);
  const dy = px(y);
  return { left: r.left - dx, top: r.top - dy, bottom: r.bottom - dy, width: r.width };
}

/**
 * Where a menu for trigger box `r` opens: below, or upward when there is less
 * than `maxHeight` below and more room above. Capped to the room on that side.
 */
export function anchoredRect(r: Box, vh: number, maxHeight: number): MenuRect {
  const below = vh - r.bottom;
  const up = below < maxHeight && r.top > below;
  const room = up ? r.top - 4 - MARGIN : vh - r.bottom - 4 - MARGIN;
  return {
    left: r.left,
    width: r.width,
    ...(up ? { bottom: vh - r.top + 4 } : { top: r.bottom + 4 }),
    ...(room < maxHeight ? { maxHeight: Math.max(0, Math.floor(room)) } : {}),
  };
}

/**
 * Pins a portalled `position: fixed` menu to its trigger in viewport coordinates.
 *
 * An absolutely positioned menu is clipped by any ancestor that scrolls or hides
 * overflow (the PDF toolbar, the phone filter row), so the menu lives on <body>.
 * It opens upward when there is less than `maxHeight` below and more room above,
 * is nudged back inside the viewport after it renders, and follows scroll/resize.
 * `remeasure` re-runs the nudge when the menu's content (and so its width) changes.
 */
export function useAnchoredMenu(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  listRef: RefObject<HTMLElement | null>,
  maxHeight: number,
  remeasure?: unknown,
) {
  const [rect, setRect] = useState<MenuRect | null>(null);

  const place = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const r = restingBox(el.getBoundingClientRect(), typeof getComputedStyle === "function" ? getComputedStyle(el).translate : undefined);
    setRect(anchoredRect(r, window.innerHeight, maxHeight));
  }, [triggerRef, maxHeight]);

  // Width is only known after paint; settles in one pass since a menu inside the margin sets no state.
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.getBoundingClientRect();
    if (!el) return;
    const overflowRight = el.right - (window.innerWidth - MARGIN);
    const overflowLeft = MARGIN - el.left;
    const dx = overflowRight > 0 ? -overflowRight : overflowLeft > 0 ? overflowLeft : 0;
    if (dx === 0) return;
    setRect((prev) => (prev ? { ...prev, left: prev.left + dx } : prev));
  }, [open, listRef, rect?.left, rect?.width, remeasure]);

  // Capture phase catches scrolls in the nested containers the trigger sits in.
  useEffect(() => {
    if (!open) return;
    let scrollRaf = 0;
    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        place();
      });
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [open, place]);

  return { rect, up: rect?.bottom != null, place };
}

/** Inline style for a menu placed by `useAnchoredMenu`. */
export function anchoredMenuStyle(rect: MenuRect): CSSProperties {
  return {
    left: rect.left,
    minWidth: rect.width,
    ...(rect.top != null ? { top: rect.top } : {}),
    ...(rect.bottom != null ? { bottom: rect.bottom } : {}),
    ...(rect.maxHeight != null ? { maxHeight: rect.maxHeight, overflowY: "auto" as const } : {}),
  };
}
