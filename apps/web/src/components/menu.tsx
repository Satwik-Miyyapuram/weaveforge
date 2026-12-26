"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { registerMenuFlyout } from "@/lib/hooks/use-dismiss-on-outside";
import { DESKTOP_BREAKPOINT_PX } from "@/lib/parts";
import { VIEWPORT_PAD } from "./viewport-pad";
import { MenuItemButton } from "./controls";

export interface MenuItem {
  id: string;
  label: ReactNode;
  /** Destructive: drawn in the danger colour. */
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  /**
   * A panel or sub-list that opens beside this row instead of closing the menu.
   * Can be either a custom ReactNode render function (e.g. ListPicker) or a
   * nested list of MenuItem objects.
   */
  submenu?: (() => ReactNode) | readonly MenuItem[];
  kind?: "item" | "separator" | "header" | "check";
  checked?: boolean;
  accelerator?: string;
  icon?: ReactNode;
  trailing?: ReactNode;
  title?: string;
  /** Shown on a phone only (under 600px); the wide screen has it elsewhere. */
  phoneOnly?: boolean;
}

export interface SubmenuPlacement {
  placementX: "left" | "right";
  placementY: "top" | "bottom";
  maxHeight: number;
  maxWidth: number;
}

const SUBMENU_GAP = 6;

/**
 * Pure calculation of viewport collision and placement for submenus.
 *
 * Flips horizontally to the left when opening to the right would overflow the
 * viewport's right edge. Flips vertically upwards when opening downwards would
 * overflow the viewport's bottom edge. Clamps max dimensions so the flyout stays
 * within safe viewport bounds with scroll.
 */
export function computeSubmenuPosition(
  anchorRect: { left: number; right: number; top: number; bottom: number; width?: number; height?: number },
  flyoutRect: { width: number; height: number },
  vw: number,
  vh: number,
  gap = SUBMENU_GAP,
  pad = VIEWPORT_PAD,
): SubmenuPlacement {
  const width = flyoutRect.width || 208;
  const height = flyoutRect.height || 100;

  // 1. Horizontal placement
  // Default opens to the right of the anchor: anchorRect.right + gap
  const spaceRight = vw - anchorRect.right - pad;
  const spaceLeft = anchorRect.left - pad;

  let placementX: "left" | "right" = "right";
  if (width + gap > spaceRight) {
    // Overflows right! Flip left if it fits on the left or if left has more room
    if (width + gap <= spaceLeft || spaceLeft > spaceRight) {
      placementX = "left";
    }
  }

  // 2. Vertical placement
  // Default aligns to top of the row: anchorRect.top - 4
  const spaceBelow = vh - (anchorRect.top - 4) - pad;
  const spaceAbove = (anchorRect.bottom + 4) - pad;

  let placementY: "top" | "bottom" = "top";
  if (height > spaceBelow) {
    // Overflows bottom! Flip up if it fits above or if above has more room
    if (height <= spaceAbove || spaceAbove > spaceBelow) {
      placementY = "bottom";
    }
  }

  const availableHeight = placementY === "bottom" ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(120, Math.min(320, Math.floor(availableHeight)));
  const availableWidth = placementX === "left" ? spaceLeft : spaceRight;
  const maxWidth = Math.max(160, Math.floor(availableWidth));

  return {
    placementX,
    placementY,
    maxHeight,
    maxWidth,
  };
}

export interface SubmenuFlyoutProps {
  /** The anchor element (the parent <li> row) used to measure collision bounds. */
  anchorRef?: React.RefObject<HTMLElement | null>;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  gap?: number;
  pad?: number;
  /** Called when Escape dismisses this submenu flyout before its parent menu. */
  onClose?: () => void;
}

function readIsDesktop(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT_PX}px)`).matches;
  }
  return window.innerWidth >= DESKTOP_BREAKPOINT_PX;
}

/**
 * Common submenu flyout container with automatic viewport boundary collision detection.
 *
 * Flips left when the right screen edge is near, and flips up when the bottom screen
 * edge is near. On narrow viewports (`< 900px`), renders inline without fixed offsets
 * so CSS stacks it full-width below the row as an accordion.
 */
export function SubmenuFlyout({
  anchorRef,
  children,
  className = "",
  style,
  gap = SUBMENU_GAP,
  pad = VIEWPORT_PAD,
  onClose,
}: SubmenuFlyoutProps) {
  const flyoutRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [isDesktop, setIsDesktop] = useState(readIsDesktop);
  const [placement, setPlacement] = useState<SubmenuPlacement>({
    placementX: "right",
    placementY: "top",
    maxHeight: 320,
    maxWidth: 320,
  });
  const [coords, setCoords] = useState<{ top?: number; bottom?: number; left?: number; right?: number } | null>(null);
  const [measured, setMeasured] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (typeof window.matchMedia === "function") {
      const mq = window.matchMedia(`(min-width: ${DESKTOP_BREAKPOINT_PX}px)`);
      const onChange = () => setIsDesktop(mq.matches);
      onChange();
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
      }
      mq.addListener?.(onChange);
      return () => mq.removeListener?.(onChange);
    }
    const onResize = () => setIsDesktop(window.innerWidth >= DESKTOP_BREAKPOINT_PX);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const canPortal =
    typeof document !== "undefined" &&
    Boolean(document.body) &&
    isDesktop;

  const hasOnClose = Boolean(onClose);
  useLayoutEffect(() => {
    const flyout = flyoutRef.current;
    if (!flyout) return;
    const anchor = anchorRef?.current ?? flyout.parentElement;
    if (!anchor) return;
    return registerMenuFlyout(flyout, anchor, hasOnClose ? () => onCloseRef.current?.() : undefined);
  }, [anchorRef, canPortal, hasOnClose]);

  useLayoutEffect(() => {
    if (!canPortal) {
      setCoords(null);
      setMeasured(true);
      return;
    }
    const flyout = flyoutRef.current;
    if (!flyout) return;
    const anchor = anchorRef?.current ?? flyout.parentElement;
    if (!anchor) return;

    const update = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const flyoutRect = flyout.getBoundingClientRect();
      const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
      const vh = typeof window !== "undefined" ? window.innerHeight : 768;

      const next = computeSubmenuPosition(anchorRect, flyoutRect, vw, vh, gap, pad);
      setPlacement(next);
      setCoords({
        ...(next.placementX === "left"
          ? { right: Math.max(pad, vw - anchorRect.left + gap) }
          : { left: Math.min(vw - pad - Math.min(flyoutRect.width || 208, next.maxWidth), anchorRect.right + gap) }),
        ...(next.placementY === "bottom"
          ? { bottom: Math.max(pad, vh - anchorRect.bottom - 4) }
          : { top: Math.max(pad, anchorRect.top - 4) }),
      });
      setMeasured(true);
    };

    update();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(flyout);
    ro?.observe(anchor);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef, canPortal, gap, pad]);

  const flyoutStyle: CSSProperties | undefined = canPortal
    ? {
        ...style,
        position: "fixed",
        zIndex: "var(--z-menu)",
        left: coords?.left ?? "auto",
        right: coords?.right ?? "auto",
        top: coords?.top ?? "auto",
        bottom: coords?.bottom ?? "auto",
        maxHeight: `${placement.maxHeight}px`,
        maxWidth: `${placement.maxWidth}px`,
        visibility: measured ? "visible" : "hidden",
      }
    : style;

  const node = (
    <div
      ref={flyoutRef}
      className={`card-menu-flyout menu-flyout card${canPortal && placement.placementX === "left" ? " flip-x" : ""}${canPortal && placement.placementY === "bottom" ? " flip-y" : ""}${className ? ` ${className}` : ""}`}
      data-menu-flyout=""
      data-placement-x={canPortal ? placement.placementX : undefined}
      data-placement-y={canPortal ? placement.placementY : undefined}
      style={flyoutStyle}
    >
      {children}
    </div>
  );

  return canPortal ? createPortal(node, document.body) : node;
}

/** A divider above each destructive item, unless one is already there, it is first, or it follows another destructive item. */
export function withDangerSeparators(items: readonly MenuItem[]): readonly MenuItem[] {
  if (!items.some((i) => i.danger)) return items;
  return items.flatMap((item, i) => {
    const prev = items[i - 1];
    const needs = item.danger && prev && prev.kind !== "separator" && !prev.danger;
    return needs ? [{ id: `${item.id}-danger-sep`, label: "", kind: "separator" as const }, item] : [item];
  });
}

export interface MenuProps {
  items: readonly MenuItem[];
  className?: string;
  onClose?: () => void;
  /** Controlled active submenu item id */
  openSubmenuId?: string | null;
  onSubmenuChange?: (id: string | null) => void;
  ariaLabel?: string;
}

/**
 * Common Menu object and renderer.
 *
 * All application menus and submenus inherit from or compose this primitive.
 * Any positioning, collision detection or accessibility adjustments stay in
 * this single origin.
 */
export function Menu({
  items,
  className = "",
  onClose,
  openSubmenuId,
  onSubmenuChange,
  ariaLabel,
}: MenuProps) {
  const [internalOpenSub, setInternalOpenSub] = useState<string | null>(null);
  const openSub = openSubmenuId !== undefined ? openSubmenuId : internalOpenSub;
  const setOpenSub = onSubmenuChange ?? setInternalOpenSub;
  const listRef = useRef<HTMLUListElement>(null);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLUListElement>) => {
      const list = listRef.current;
      if (!list) return;

      const buttons = Array.from(
        list.querySelectorAll<HTMLButtonElement>("li > button.wf-item:not(:disabled)"),
      );
      const activeIndex = buttons.findIndex((b) => b === document.activeElement);

      // A submenu list sits inside its parent's list. Keys handled here stop
      // so the parent does not move focus a second time.
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        const next = activeIndex < buttons.length - 1 ? activeIndex + 1 : 0;
        buttons[next]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const prev = activeIndex > 0 ? activeIndex - 1 : buttons.length - 1;
        buttons[prev]?.focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (openSub) {
          setOpenSub(null);
        } else {
          onClose?.();
        }
      } else if (e.key === "ArrowLeft") {
        if (openSub) {
          e.preventDefault();
          e.stopPropagation();
          setOpenSub(null);
        }
      }
    },
    [onClose, openSub, setOpenSub],
  );

  return (
    <ul
      ref={listRef}
      className={`card-menu-list menu-list${className ? ` ${className}` : ""}`}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
    >
      {withDangerSeparators(items).map((item) => (
        <MenuItemRow
          key={item.id}
          item={item}
          isOpen={openSub === item.id}
          onToggleSubmenu={() => setOpenSub(openSub === item.id ? null : item.id)}
          onCloseSubmenu={() => setOpenSub(null)}
          onClose={onClose}
        />
      ))}
    </ul>
  );
}

function MenuItemRow({
  item,
  isOpen,
  onToggleSubmenu,
  onCloseSubmenu,
  onClose,
}: {
  item: MenuItem;
  isOpen: boolean;
  onToggleSubmenu: () => void;
  onCloseSubmenu: () => void;
  onClose?: () => void;
}) {
  const rowRef = useRef<HTMLLIElement>(null);

  if (item.kind === "separator") {
    return <li key={item.id} role="separator" className="title-bar-sep menu-sep" />;
  }

  const hasSubmenu = Boolean(item.submenu);

  const renderSubmenuContent = () => {
    if (!item.submenu) return null;
    if (typeof item.submenu === "function") {
      return item.submenu();
    }
    if (Array.isArray(item.submenu)) {
      return <Menu items={item.submenu} onClose={onClose} />;
    }
    return null;
  };

  return (
    <li
      ref={rowRef}
      className={`menu-row${hasSubmenu ? " card-menu-row" : ""}${item.phoneOnly ? " menu-row--phone" : ""}`}
      role="none"
    >
      <MenuItemButton kind={item.kind === "check" ? "checkbox" : "item"} checked={item.checked === true}
        danger={item.danger}
        disabled={item.disabled}
        title={item.title}
        aria-haspopup={hasSubmenu ? "menu" : undefined}
        aria-expanded={hasSubmenu ? isOpen : undefined}
        onClick={() => {
          if (hasSubmenu) {
            onToggleSubmenu();
            return;
          }
          onClose?.();
          item.onSelect?.();
        }}
      >
        {item.icon && <span className="menu-item-icon" aria-hidden="true">{item.icon}</span>}
        <span className="menu-item-label">{item.label}</span>
        {item.accelerator && <kbd className="title-bar-kbd menu-kbd">{item.accelerator}</kbd>}
        {item.trailing && <span className="menu-item-trailing">{item.trailing}</span>}
        {hasSubmenu && (
          <span className="card-menu-more menu-more" aria-hidden="true">
            ›
          </span>
        )}
      </MenuItemButton>
      {hasSubmenu && isOpen && (
        <SubmenuFlyout anchorRef={rowRef} onClose={onCloseSubmenu}>
          {renderSubmenuContent()}
        </SubmenuFlyout>
      )}
    </li>
  );
}
