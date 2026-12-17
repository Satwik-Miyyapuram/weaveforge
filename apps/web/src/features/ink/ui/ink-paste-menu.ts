/**
 * The page's Paste menu. A right-click, or a long press in pointer mode, opens
 * it; Paste reads the clipboard and hands what it holds to the page's own
 * paste doors (figures, strokes, images) as a paste event, so a menu paste and
 * Ctrl+V take the same path.
 */
import { useCallback, useEffect, useRef } from "react";

import { openContextMenu } from "@/components/context-menu-store";

/** How long a press is held, unmoved, before it is a hold (ms). */
export const LONG_PRESS_MS = 500;
/** How far a press may wander and still be a hold (CSS px). */
const LONG_PRESS_SLOP = 10;

/** The part of `navigator.clipboard` the menu reads. */
export interface ClipboardSource {
  read(): Promise<readonly { types: readonly string[]; getType(type: string): Promise<Blob> }[]>;
  readText(): Promise<string>;
}

/** The clipboard's images as files and its text; empty where it is denied. */
export async function readClipboardPayload(clipboard: ClipboardSource): Promise<{ files: File[]; text: string }> {
  const files: File[] = [];
  let text = "";
  try {
    for (const item of await clipboard.read()) {
      for (const type of item.types) {
        if (type.startsWith("image/")) {
          const blob = await item.getType(type);
          files.push(new File([blob], `pasted.${type.slice("image/".length)}`, { type }));
        } else if (type === "text/plain" && !text) {
          text = await (await item.getType(type)).text();
        }
      }
    }
  } catch {
    try {
      text = await clipboard.readText();
    } catch {
      // Denied both ways: nothing to paste.
    }
  }
  return { files, text };
}

/**
 * Paste the clipboard into the page whose wrap is `wrap`: false when the
 * clipboard is empty or denied.
 */
export async function pasteFromClipboard(
  wrap: HTMLElement | null,
  clipboard: ClipboardSource = navigator.clipboard,
): Promise<boolean> {
  const { files, text } = await readClipboardPayload(clipboard);
  if (!wrap || (files.length === 0 && !text)) return false;
  const data = new DataTransfer();
  for (const file of files) data.items.add(file);
  if (text) data.setData("text/plain", text);
  // The paste doors only answer while the page holds focus.
  wrap.focus({ preventScroll: true });
  window.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  return true;
}

/** Open the Paste menu at `at`. */
export function openPasteMenu(at: { clientX: number; clientY: number; preventDefault?: () => void }, onPaste: () => void): void {
  openContextMenu(at, [{ id: "ink-paste", label: "Paste", onSelect: onPaste }]);
}

/**
 * A press held still for {@link LONG_PRESS_MS} calls `onHold` with where it
 * began; a move past the slop, or a lift, cancels it.
 */
export function useLongPress(onHold: ((at: { clientX: number; clientY: number }) => void) | null) {
  const held = useRef<{ id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const cancel = useCallback(() => {
    if (held.current) clearTimeout(held.current.timer);
    held.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  const down = useCallback(
    (event: { pointerId: number; clientX: number; clientY: number }) => {
      cancel();
      if (!onHold) return;
      const at = { clientX: event.clientX, clientY: event.clientY };
      const timer = setTimeout(() => {
        held.current = null;
        onHold(at);
      }, LONG_PRESS_MS);
      held.current = { id: event.pointerId, x: at.clientX, y: at.clientY, timer };
    },
    [cancel, onHold],
  );
  const move = useCallback(
    (event: { pointerId: number; clientX: number; clientY: number }) => {
      const h = held.current;
      if (h && h.id === event.pointerId && Math.hypot(event.clientX - h.x, event.clientY - h.y) > LONG_PRESS_SLOP) cancel();
    },
    [cancel],
  );
  return { down, move, up: cancel };
}
