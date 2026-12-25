"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { placePopover } from "@/components/popover";
import { VIEWPORT_PAD } from "@/components/viewport-pad";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { useDismissOnOutside } from "@/lib/hooks/use-dismiss-on-outside";

const GAP = 6;

/** The anchored box a popover was opened from, in viewport pixels. */
export interface AnchorBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PopoverLayerProps {
  /** Changing this re-places the panel — pass the mention's key. */
  anchorKey: string;
  /** The clicked mention's box in viewport pixels, or null for a keyboard open. */
  anchor: AnchorBox | null;
  onRequestClose: () => void;
  children: React.ReactNode;
}

function liveAnchorEl(key: string): HTMLElement | null {
  if (typeof document === "undefined" || typeof CSS === "undefined" || typeof CSS.escape !== "function") return null;
  return document.querySelector<HTMLElement>(`[data-mention-key="${CSS.escape(key)}"]`);
}

/**
 * The mention's box right now, preferring the element the overlay painted so
 * the panel follows the text it describes instead of hanging where it was
 * clicked. Falls back to the box captured at open when the element is gone —
 * the page was re-rendered and this is a stale panel either way, but a correct
 * position beats a vanished one.
 */
function liveAnchor(key: string, fallback: AnchorBox): { box: AnchorBox; inModal: boolean } {
  const el = liveAnchorEl(key);
  if (!el) return { box: fallback, inModal: false };
  const rect = el.getBoundingClientRect();
  const inModal = Boolean(el.closest('[aria-modal="true"], .modal'));
  return {
    box: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    inModal,
  };
}

/**
 * A popover pinned to a mention inside the page.
 *
 * The library `Popover` anchors to a trigger button it renders, which is no use
 * when the anchor is a box in the text layer. This is the same idea — fixed
 * position, measured off-screen first so it never flashes in flow, flipped above
 * the anchor when there is no room below, repositioned on resize — with a
 * rectangle as the origin, and it re-reads that rectangle on scroll so the panel
 * stays on the sentence it belongs to.
 *
 * Portalled to `document.body` so `overflow: hidden` / `contain: paint` on the
 * reader scroller never clips it. Focus moves into the panel on open and returns
 * to whatever had it on close.
 */
export function PopoverLayer({ anchorKey, anchor, onRequestClose, children }: PopoverLayerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (!anchor || anchor.width <= 0 || anchor.height <= 0) {
      // Without a box there is nothing to sit beside — a keyboard-invoked open
      // for a mention that did not render geometry. Leave the panel in the
      // accessibility tree rather than guessing a spot over unrelated text.
      setPos({ position: "fixed", top: -9999, left: -9999, visibility: "hidden" });
      return;
    }

    const place = () => {
      const { box, inModal } = liveAnchor(anchorKey, anchor);
      const pw = panel.offsetWidth;
      const ph = panel.scrollHeight || panel.offsetHeight;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      let left = box.left + box.width / 2 - pw / 2;
      left = Math.max(VIEWPORT_PAD, Math.min(left, vw - pw - VIEWPORT_PAD));

      const titlebarH =
        typeof getComputedStyle === "function"
          ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--titlebar-h")) || 0
          : 0;
      const topPad = Math.max(VIEWPORT_PAD, titlebarH + GAP);
      const { top, maxHeight } = placePopover(
        { top: box.top, bottom: box.top + box.height },
        ph,
        vh,
        VIEWPORT_PAD,
        topPad,
      );

      setPos({
        position: "fixed",
        top,
        left,
        right: "auto",
        ...(ph > maxHeight ? { maxHeight, overflowY: "auto" as const } : {}),
        zIndex: inModal ? "var(--z-menu)" : "var(--z-popover)",
        visibility: "visible",
      });
    };

    // Measure off-screen so the panel never flashes in document flow.
    setPos({ position: "fixed", top: -9999, left: -9999, visibility: "hidden" });
    place();
    const ro = new ResizeObserver(place);
    ro.observe(panel);
    window.addEventListener("resize", place);
    // Capture phase: the reader scrolls an inner element, not the window.
    window.addEventListener("scroll", place, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchorKey, anchor]);

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(
      'a[href],button:not([disabled]),textarea,input,select,[tabindex]:not([tabindex="-1"])',
    );
    (first ?? panel)?.focus();
    // `preventScroll`: closing from "Jump to entry" scrolls the reader away,
    // and refocusing the cite link would drag it straight back.
    return () => restoreRef.current?.focus?.({ preventScroll: true });
  }, []);

  // A kept-alive Papers screen that is hidden must not react to Escape.
  const screenActive = useScreenActive();
  useEffect(() => {
    if (!screenActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onRequestClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onRequestClose, screenActive]);

  useDismissOnOutside(true, onRequestClose, panelRef);

  const panel = (
    <div
      ref={panelRef}
      className="pdf-reader-ref-popover card"
      role="dialog"
      aria-label="Reference"
      tabIndex={-1}
      style={pos}
      data-popover="reference"
    >
      {children}
    </div>
  );

  // `document.body` is safe here in a browser; headless tests without a body fall back inline.
  return typeof document !== "undefined" && document.body ? createPortal(panel, document.body) : panel;
}
