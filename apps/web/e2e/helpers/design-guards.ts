import type { Page } from "@playwright/test";

import { COARSE_EXEMPT } from "./button-cells.mjs";

/**
 * The two design guards that need a laid-out page (design D20, R9):
 *
 * - G5, targets: anything you can press is at least 24px each way (WCAG
 *   2.5.8). Under a finger, a reader toolbar button and every .wf-btn and
 *   .wf-tool ask 44px (WCAG 2.5.5, Apple HIG), except the small kinds in
 *   COARSE_EXEMPT. A link inside a sentence is exempt, as 2.5.8 exempts it.
 * - G6, overflow: no text is cut off without an ellipsis, and the page itself
 *   never scrolls sideways.
 *
 * Each returns what it found, so a failing spec names the element instead of
 * printing a count.
 */

export const TARGET_MIN = 24;
export const READER_TOOLBAR_MIN = 44;

const PRESSABLE = [
  "button",
  "a[href]",
  "summary",
  "select",
  "textarea",
  "input:not([type=hidden])",
  "[role=button]",
  "[role=tab]",
  "[role=menuitem]",
  "[role=checkbox]",
  "[role=switch]",
  "[role=option]",
].join(",");

// Surfaces that draw their own content: the text editor, canvases, the ink
// layer and the PDF page. Their insides are not app chrome.
const DRAWN = ".cm-editor, canvas, svg, [class*=ink-canvas], [class*=pdf-reader-page]";

/** G5: pressable things smaller than their bar, as "label WxH (min N)". */
export function smallTargets(page: Page, options?: { enforceCoarse?: boolean }): Promise<string[]> {
  return page.evaluate(
    ({ pressable, drawn, exempt, min, readerMin, enforceCoarse }) => {
      // The desktop app keeps desktop sizes under a coarse pointer (a pen laptop),
      // unless a touch-emulation guard explicitly asks to enforce the 44px bar.
      const coarse =
        matchMedia("(pointer: coarse)").matches &&
        (enforceCoarse || !document.documentElement.hasAttribute("data-desktop"));
      const all: { box: Element; r: DOMRect; bar: number; label: string }[] = [];
      for (const el of document.querySelectorAll<HTMLElement>(pressable)) {
        if (el.closest(drawn) && !el.closest("[role=toolbar]")) continue;
        const style = getComputedStyle(el);
        if (style.visibility !== "visible" || el.closest("[inert], [aria-hidden=true]")) continue;
        // A checkbox or radio is pressed through its label.
        const box = (el instanceof HTMLInputElement && /checkbox|radio/.test(el.type) && el.closest("label")) || el;
        const r = box.getBoundingClientRect();
        // Not on screen, or a screen-reader-only control (1px, clipped).
        if (r.width <= 1 || r.height <= 1 || r.bottom <= 0 || r.right <= 0) continue;
        if (r.top >= innerHeight || r.left >= innerWidth) continue;
        // WCAG 2.5.8: a link in a line of text is exempt.
        if (el.tagName === "A" && style.display === "inline") continue;
        const reader = el.closest("[role=toolbar]")?.closest(".reader-screen, [class*=reader]");
        const control = el.matches(".wf-btn, .wf-tool");
        const bar = coarse && !el.matches(exempt) && (reader || control) ? readerMin : min;
        const label = (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 40);
        all.push({ box, r, bar, label });
      }
      const small = (t: (typeof all)[number]) => t.r.width + 0.5 < t.bar || t.r.height + 0.5 < t.bar;
      const centre = (r: DOMRect) => [r.left + r.width / 2, r.top + r.height / 2] as const;
      // WCAG 2.5.8 spacing exception (24px bar only; 2.5.5's 44px has none):
      // a 24px circle on the target's centre touches no other target, and no
      // other undersized target's circle (centres 24px apart). A parent or
      // child target counts too: 2.5.8 has no carve-out for nesting.
      const spaced = (t: (typeof all)[number]) => {
        const [x, y] = centre(t.r);
        return all.every((o) => {
          if (o.box === t.box) return true;
          const dx = Math.max(o.r.left - x, 0, x - o.r.right), dy = Math.max(o.r.top - y, 0, y - o.r.bottom);
          if (Math.hypot(dx, dy) < min / 2) return false;
          const [ox, oy] = centre(o.r);
          return !small(o) || Math.hypot(ox - x, oy - y) >= min;
        });
      };
      return all
        .filter((t) => small(t) && (t.bar !== min || !spaced(t)))
        .map((t) => `${t.label} ${Math.round(t.r.width)}x${Math.round(t.r.height)} (min ${t.bar})`);
    },
    {
      pressable: PRESSABLE,
      drawn: DRAWN,
      exempt: COARSE_EXEMPT,
      min: TARGET_MIN,
      readerMin: READER_TOOLBAR_MIN,
      enforceCoarse: options?.enforceCoarse === true,
    },
  );
}

/** G6: text cut off without an ellipsis or line clamp, as "class: text". */
export function clippedText(page: Page): Promise<string[]> {
  return page.evaluate((drawn) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (!el.offsetParent || el.closest(drawn)) continue;
      // Screen-reader-only text is clipped to a 1px box on purpose.
      if (el.clientWidth <= 1 && el.clientHeight <= 1) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!own) continue;
      const s = getComputedStyle(el);
      if (!/hidden|clip/.test(s.overflowX) || el.scrollWidth <= el.clientWidth + 1) continue;
      if (s.textOverflow === "ellipsis" || s.webkitLineClamp !== "none") continue;
      const name = el.className.toString() || el.tagName;
      out.push(`${name.slice(0, 40)}: ${el.textContent!.trim().slice(0, 40)}`);
    }
    return out;
  }, DRAWN);
}

/** G6: how far the page scrolls sideways (0 when it does not). */
export function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    return Math.max(0, doc.scrollWidth - innerWidth);
  });
}
