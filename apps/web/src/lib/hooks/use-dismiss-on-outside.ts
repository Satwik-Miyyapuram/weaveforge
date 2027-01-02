"use client";

import { useEffect, type RefObject } from "react";
import { useScreenActive } from "./use-screen-active";

interface FlyoutEntry {
  flyout: Element;
  anchor: HTMLElement;
  onClose?: () => void;
}

/**
 * Active `SubmenuFlyout` instances, ordered from oldest to newest so Escape
 * closes the innermost open flyout before dismissing its parent menu/popover.
 */
const activeFlyouts: FlyoutEntry[] = [];
const flyoutByElement = new WeakMap<Element, FlyoutEntry>();

/** Register a mounted `SubmenuFlyout` with its anchor element and close callback. */
export function registerMenuFlyout(
  flyout: Element,
  anchor: HTMLElement,
  onClose?: () => void,
): () => void {
  const entry: FlyoutEntry = { flyout, anchor, onClose };
  flyoutByElement.set(flyout, entry);
  activeFlyouts.push(entry);
  return () => {
    if (flyoutByElement.get(flyout) === entry) flyoutByElement.delete(flyout);
    const index = activeFlyouts.indexOf(entry);
    if (index >= 0) activeFlyouts.splice(index, 1);
  };
}

function isNodeInstance(value: unknown): value is Node {
  if (!value || typeof value !== "object") return false;
  return typeof Node === "undefined" || value instanceof Node;
}

function refContains(ref: RefObject<HTMLElement | null>, node: unknown): boolean {
  if (!ref.current || !isNodeInstance(node)) return false;
  return ref.current.contains(node);
}

/**
 * Whether `target` sits inside `refs` or inside a portalled `[data-menu-flyout]`
 * whose anchor chain belongs to `refs`.
 */
export function isTargetWithinOrOwnedFlyout(
  target: unknown,
  refs: readonly RefObject<HTMLElement | null>[],
): boolean {
  if (!target) return false;
  if (refs.some((ref) => refContains(ref, target))) return true;

  type ClosestLike = {
    closest?: (selector: string) => unknown;
    parentElement?: { closest?: (selector: string) => unknown } | null;
  };
  let cursor: ClosestLike | null = target as ClosestLike;
  const visited = new Set<unknown>();
  while (cursor) {
    const flyout: unknown =
      cursor.closest?.("[data-menu-flyout]") ??
      cursor.parentElement?.closest?.("[data-menu-flyout]") ??
      null;
    if (!flyout || visited.has(flyout)) break;
    visited.add(flyout);
    const entry: FlyoutEntry | undefined =
      typeof flyout === "object" ? flyoutByElement.get(flyout as Element) : undefined;
    if (!entry) {
      // Unregistered non-DOM mock in headless unit tests keeps fallback behavior;
      // registered/real DOM flyouts must prove ownership by `refs`.
      return !(typeof Element !== "undefined" && flyout instanceof Element);
    }
    if (refs.some((ref) => refContains(ref, entry.anchor))) return true;
    cursor = entry.anchor;
  }
  return false;
}

/** Close the deepest open flyout owned by `refs` that can close itself, if any. */
function closeDeepestOwnedFlyout(refs: readonly RefObject<HTMLElement | null>[]): boolean {
  for (let i = activeFlyouts.length - 1; i >= 0; i -= 1) {
    const entry = activeFlyouts[i]!;
    if (entry.onClose && isTargetWithinOrOwnedFlyout(entry.anchor, refs)) {
      entry.onClose();
      return true;
    }
  }
  return false;
}

/**
 * Closes a popover when the reader clicks away from it or presses Escape.
 *
 * Eight components had written this out, all slightly differently, which is how
 * two of them ended up without an Escape key and one kept a document-level
 * mousedown listener installed while it was closed.
 *
 * `within` may name more than one element. A menu portalled out of its trigger
 * is still "inside" as far as the reader is concerned, and treating it as
 * outside closes it before the click reaches the option they aimed at.
 */
export function useDismissOnOutside(
  open: boolean,
  onDismiss: () => void,
  within: RefObject<HTMLElement | null> | readonly RefObject<HTMLElement | null>[],
): void {
  const screenActive = useScreenActive();

  // Close open portaled popovers/menus immediately when their keep-alive screen hides.
  useEffect(() => {
    if (open && !screenActive) onDismiss();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, screenActive]);

  useEffect(() => {
    if (!open || !screenActive) return;
    const refs = Array.isArray(within) ? within : [within as RefObject<HTMLElement | null>];

    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (isTargetWithinOrOwnedFlyout(target, refs)) return;
      onDismiss();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Let an open submenu flyout owned by this menu/popover close first
      // without dismissing the whole parent menu.
      if (closeDeepestOwnedFlyout(refs)) {
        event.preventDefault?.();
        event.stopPropagation();
        return;
      }
      // Escape closes only the popover, not a modal it opened from.
      event.stopPropagation();
      onDismiss();
    };

    // `pointerdown` rather than `click`: a click that starts inside the panel
    // and ends outside it is a drag-select, not a dismissal. Not `mousedown`,
    // and in the capture phase: the pen canvases cancel the pointer's default,
    // which suppresses `mousedown`, and may stop the event before it bubbles.
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
    // `onDismiss` is a setter or a small closure at every call site; including
    // it would re-install both listeners on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, screenActive]);
}
