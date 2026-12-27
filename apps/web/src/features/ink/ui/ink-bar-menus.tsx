"use client";

/**
 * The bar's two drop-downs: print/export, and the page layout the ink sits on.
 *
 * They live beside the bar rather than inside it because a menu owns state the
 * bar does not care about — which list is open, where it had to be shifted to
 * stay inside the toolbar, and which click closes it — and because the bar is
 * long enough without them.
 *
 * Both are drawn only when their handlers are handed over, so the PDF reader,
 * which prints nothing and has no paper of its own, shows neither.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { type InkPaper } from "@weaveforge/core";

/**
 * The edge the palette is docked to, or "" when it is not. The dock only moves
 * the palette in focus mode (CSS); elsewhere the bar is a plain row, and its
 * lists drop under their buttons like every other menu.
 */
/**
 * One entry a document adds to the bar's Insert or More: a report's experiment
 * artifact, a paper note's citation format. With `checked` it is one of a set
 * (a radio) and the menu stays open; without, an action that closes it.
 */
export interface InkMenuAction {
  label: string;
  onSelect: () => void;
  checked?: boolean;
  title?: string;
  icon?: ReactNode;
}

/** A headed group of a document's own entries in More. */
export interface InkMenuSection {
  label: string;
  items: readonly InkMenuAction[];
}

export function barMenuDock(menu: Element): string {
  if (!menu.closest(".is-focus")) return "";
  return menu.closest(".ink-palette")?.getAttribute("data-dock") ?? "";
}

type Box = { top: number; bottom: number; left: number; right: number };
export type BarMenuPos = { top: number; left: number; maxHeight?: number };

/** Where a list of size lw x lh opens for a button at `mr`, kept on screen; it scrolls inside below `maxHeight`. */
export function placeBarMenu(
  mr: Box,
  dock: string,
  { lw, lh, vw, vh }: { lw: number; lh: number; vw: number; vh: number },
): BarMenuPos {
  const pad = 8;
  let top = mr.bottom + 6;
  let left = mr.right - lw;
  let sideDocked = false;

  if (dock === "left" || (dock.includes("left") && mr.left < 100)) {
    left = mr.right + 6;
    top = mr.top;
    sideDocked = true;
  } else if (dock === "right" || (dock.includes("right") && mr.right > vw - 100)) {
    left = mr.left - lw - 6;
    top = mr.top;
    sideDocked = true;
  } else if (dock === "bottom" || mr.top > vh / 2) {
    top = Math.max(pad, mr.top - lh - 6);
    const maxHeight = Math.max(120, mr.top - 6 - top);
    left = Math.max(pad, Math.min(left, vw - lw - pad));
    return { top: Math.round(top), left: Math.round(left), maxHeight: Math.round(maxHeight) };
  }

  left = Math.max(pad, Math.min(left, vw - lw - pad));
  // Side-docked palettes shift vertically to fit; top-bar drop-downs stay anchored below their
  // trigger button and scroll inside `maxHeight` instead of sliding up over the toolbar/title bar.
  if (sideDocked) {
    top = Math.max(pad, Math.min(top, vh - lh - pad));
  } else {
    top = Math.max(pad, top);
  }
  top = Math.round(top);
  return { top, left: Math.round(left), maxHeight: Math.max(0, vh - top - pad) };
}

/**
 * One drop-down's own state: open or not, and the two refs it needs.
 *
 * The bar wraps, so a button can sit at the left end of a row on a narrow pane
 * and at the right end of one on a wide one — a fixed `left` or `right`
 * therefore hangs the list off the edge about half the time, and the pane clips
 * it (`overflow: hidden`, so a floating menu cannot escape it). Measured rather
 * than guessed, before the paint, and clamped to the bar rather than to the
 * window because the bar is what the clipping ancestor is sized to.
 */
export function useBarMenu(content?: unknown) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<BarMenuPos>({ top: -9999, left: -9999 });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      // The list may be portalled out of the menu, so it counts as inside too.
      if (!menuRef.current?.contains(target) && !listRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const list = listRef.current;
    if (!menu || !list) return;

    const place = () => {
      const lr = list.getBoundingClientRect();
      const view = { lw: lr.width || 240, lh: lr.height || 260, vw: window.innerWidth, vh: window.innerHeight };
      setPos(placeBarMenu(menu.getBoundingClientRect(), barMenuDock(menu), view));
    };

    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    // The toolbar's fold can hide the button while its list is open: close the
    // list rather than leave it anchored to nothing.
    const watch =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (menu.getClientRects().length === 0) setOpen(false);
            else place();
          });
    watch?.observe(menu);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      watch?.disconnect();
    };
    // `content`: a list swapped in place (More's Insert ›) is measured afresh.
  }, [open, content]);

  /** Close the menu, then run what was chosen. */
  const choose = (run: () => void) => () => {
    setOpen(false);
    run();
  };

  return { open, setOpen, menuRef, listRef, pos, choose };
}

/**
 * The open list of a bar drop-down, portalled to the body at the spot
 * `useBarMenu` measured, so a pane's `overflow: hidden` cannot clip it.
 */
export function BarMenuList({
  label,
  className,
  listRef,
  pos,
  children,
}: {
  label: string;
  className?: string;
  listRef: RefObject<HTMLDivElement | null>;
  pos: BarMenuPos;
  children: ReactNode;
}) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className={className ? `ink-menu-list ${className}` : "ink-menu-list"}
      role="menu"
      aria-label={label}
      ref={listRef}
      style={{
        position: "fixed",
        top: `${pos.top}px`,
        left: `${pos.left}px`,
        right: "auto",
        bottom: "auto",
        width: "max-content",
        maxWidth: "min(340px, calc(100vw - 16px))",
        // A list taller than the room below its top scrolls inside it rather than off the window.
        maxHeight: pos.maxHeight != null ? `${pos.maxHeight}px` : "calc(100dvh - 16px)",
        overflowY: "auto",
        zIndex: "var(--z-menu)",
        transform: "none",
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export interface PrintMenuProps {
  onPrint: () => void;
  onExportPng: () => void;
  /** Vector export; absent, the item is not offered. */
  onExportSvg?: () => void;
}

export interface PaperMenuProps {
  paper: InkPaper;
  onPaper: (paper: InkPaper) => void;
}
