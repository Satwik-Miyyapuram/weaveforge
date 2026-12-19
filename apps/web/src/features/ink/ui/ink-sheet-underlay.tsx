"use client";

import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { renderMarkdownPlain, type WikilinkResolver } from "@/components/markdown/markdown";
import { loadedMathRenderer, loadMathRenderer } from "@/components/markdown/math-renderer";
import { upgradeMermaidFences } from "@/lib/mermaid-render";
import { readyCore } from "@/lib/rust-core";
import { logToApp } from "@/lib/error-report/app-log";

/** Load the maths renderer; on failure log it and answer false, so the sheet shows raw TeX (20-02). */
export async function loadMathOrLog(load: () => Promise<unknown> = loadMathRenderer): Promise<boolean> {
  try {
    await load();
    return true;
  } catch (err) {
    logToApp({ level: "warn", source: "ink", message: "Could not load the maths renderer", detail: String(err) });
    return false;
  }
}

/**
 * Text underlay for an ink page: renders the note's markdown/text content
 * directly on the paper sheet under the transparent ink drawing canvas.
 *
 * The text is rendered as markdown (headings, lists, math, tables, fenced
 * code) through the same renderer Read mode uses for prose, so an ink note
 * reads the same on the sheet as it does in the reader.
 *
 * `pointer-events: none` and `user-select: none` ensure that all pointer events
 * (stylus, touch, mouse) pass cleanly to the ink canvas so freehand writing,
 * highlighting and drawing work seamlessly over the text. The read sheet has
 * no pen, so there its links alone take clicks (`onWikilinkClick`).
 */

/**
 * The underlay's geometry, shared with the text flow (§ink-text-flow).
 *
 * Every length is a page length — 0.1 mm units, scaled to the screen — not a
 * screen length. The font used to be `max(12, 15·scale)` px: at fit-width
 * that is 12 px, about 3 mm on the paper, and it did not grow with zoom
 * until 80 %. Handwriting with the default 0.3 mm pen is 4–5 mm tall, so what
 * was written could never be the size of the text beside it, and a page held
 * a different number of rows at every zoom. 4.8 mm type on a 7.2 mm pitch is
 * college-ruled paper written with a fine-liner: the text, the ruling and the
 * ink all live on the page, and zoom only magnifies.
 */
export const INK_UNDERLAY = {
  /** Top and bottom margin, 12 mm. */
  padY: (scale: number) => 120 * scale,
  /** Left and right margin, 15 mm. */
  padX: (scale: number) => 150 * scale,
  /** 4.8 mm — about 13.5 pt on paper, the height of a 0.3 mm pen's writing. */
  fontSize: (scale: number) => 48 * scale,
  /** 4.8 mm × 1.5 = 7.2 mm, the pitch of college-ruled paper. */
  lineHeight: 1.5,
};

/**
 * The sheet's ruling, as CSS variables: one rule per text row, the first one
 * on the underlay's top padding, so ruled and wide paper line up with the
 * rendered markdown at every zoom (the CSS pitch is read by `.paper-ruled`
 * and `.paper-wide`).
 */
export function inkSheetRuleStyle(scale: number): Record<`--${string}`, string> {
  const row = INK_UNDERLAY.fontSize(scale) * INK_UNDERLAY.lineHeight;
  return {
    "--ink-rule": `${row}px`,
    "--ink-rule-offset": `${INK_UNDERLAY.padY(scale)}px`,
  };
}

/**
 * Mermaid lays a diagram out at the document's 16 px (see the `.md-mermaid`
 * rule in editor-workspace.css); this is the whole-diagram zoom that brings it
 * to the sheet's text size.
 */
export function diagramZoom(fontSize: number): Record<"--ink-diagram-zoom", string> {
  return { "--ink-diagram-zoom": (fontSize / 16).toFixed(4) };
}

/**
 * Zoom that shrinks a table `need` px wide into a sheet `box` px wide; 1 when
 * it already fits. The sheet cannot scroll sideways (ink takes the pointer),
 * so a wide table is scaled down whole rather than clipped or broken into
 * one letter per line.
 */
export function tableFitZoom(box: number, need: number): number {
  if (box <= 0 || need <= box) return 1;
  return Math.floor((box / need) * 1000) / 1000;
}

function fitTablesToSheet(root: HTMLElement): void {
  for (const table of root.querySelectorAll<HTMLElement>(".md-table")) {
    table.style.zoom = "";
    table.style.zoom = String(tableFitZoom(table.clientWidth, table.scrollWidth));
  }
}

export function InkSheetTextUnderlay({
  text,
  scale,
  resolveImageSrc,
  resolveWikilink,
  onWikilinkClick,
}: {
  text: string;
  scale: number;
  /** `[[target]]` → its link. Without one a wikilink shows as its own source. */
  resolveWikilink?: WikilinkResolver;
  /**
   * Follows a clicked link. Only where no pen owns the sheet (the read
   * sheet): with it the links take clicks, the rest of the text still does not.
   */
  onWikilinkClick?: (event: MouseEvent<HTMLElement>) => void;
  /**
   * `vault:`/`paperimg:` src → a fetchable URL, or null to drop the image.
   *
   * The sheet is the only surface that renders through the plain synchronous
   * pass, and that pass cannot fetch anything itself. Without a resolver the
   * image prefixes it does not know (`paperimg:` on a paper's Notes) came out
   * as their own markdown source — the note showed a line of text where Read
   * mode showed a figure. The identity must be stable: see `useStableResolver`.
   */
  resolveImageSrc?: (src: string) => string | null;
}) {
  // KaTeX is loaded on demand (see `components/markdown/math-renderer`), so a note
  // with maths paints placeholders on the first pass and the formula once the
  // chunk lands. This underlay renders once and would otherwise never re-render —
  // keeping the raw TeX on the paper for as long as the sheet is open, and in the
  // exported image with it.
  const [mathReady, setMathReady] = useState(false);
  useEffect(() => {
    if (mathReady || !readyCore().containsMath(text)) return;
    let cancelled = false;
    void loadMathOrLog().then((ok) => {
      if (ok && !cancelled) setMathReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [text, mathReady]);

  const html = useMemo(() => {
    if (!text.trim()) return "";
    // The renderer is chosen here rather than left to `renderPlainMarkdown`'s own
    // fallback, so `mathReady` is a dependency this render genuinely reads —
    // reaching for the module-level cache instead would behave identically and
    // leave the dependency invisible to a reader and to the lint rule.
    return renderMarkdownPlain(text, {
      ...(resolveImageSrc ? { resolveImageSrc } : {}),
      ...(resolveWikilink ? { resolveWikilink } : {}),
      mathRenderer: mathReady ? loadedMathRenderer() : null,
    });
  }, [text, resolveImageSrc, resolveWikilink, mathReady]);
  const ref = useRef<HTMLDivElement | null>(null);
  const markup = useMemo(() => ({ __html: html }), [html]);
  // Mermaid fences upgrade to diagrams after paint; the sync pass above
  // already shows their source, so a note without one pays nothing.
  useEffect(() => {
    const root = ref.current;
    if (!root || !root.querySelector('pre[data-lang="mermaid"]')) return;
    void upgradeMermaidFences(root);
  }, [html]);
  useEffect(() => {
    const root = ref.current;
    if (root?.querySelector(".md-table")) fitTablesToSheet(root);
  }, [html, scale]);
  if (!html) return null;
  return (
    <div
      // Keyed by the html string, so a later pass is a *new* element rather
      // than a reconciliation of the old one. An image's src changes when its
      // blob lands, and React applies `innerHTML` by node identity: without
      // the key the second pass left the raw `paperimg:` reference in place and
      // the figure stayed missing while Read mode showed it.
      key={html}
      ref={ref}
      className={`ink-sheet-text-underlay markdown${onWikilinkClick ? " ink-links-live" : ""}`}
      onClick={onWikilinkClick}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        padding: `${INK_UNDERLAY.padY(scale)}px ${INK_UNDERLAY.padX(scale)}px`,
        fontSize: `${INK_UNDERLAY.fontSize(scale)}px`,
        lineHeight: INK_UNDERLAY.lineHeight,
        ...diagramZoom(INK_UNDERLAY.fontSize(scale)),
        color: "var(--text)",
        pointerEvents: "none",
        userSelect: "none",
        zIndex: 0,
        overflow: "hidden",
        wordBreak: "break-word",
        opacity: 0.88,
      }}
      dangerouslySetInnerHTML={markup}
    />
  );
}

/**
 * Extract human text from a page, excluding background and figure lines.
 *
 * Both schemes are matched. A paper's Notes sheet writes its figures as
 * `paperimg:`, and a filter that only knew `vault:` let those lines through —
 * so the figure appeared twice: once placed, and once as its own markdown
 * source under the text.
 */
export function pureInkPageText(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !INK_BACKGROUND_LINE.test(line.trim()) && !INK_FIGURE_LINE.test(line.trim()))
    .join("\n")
    .trim();
}

/**
 * An image path may hold spaces and balanced brackets (`Untitled (2).note.md/…`);
 * a pattern that stopped at either left such lines in the text as markdown.
 */
const IMAGE_PATH = String.raw`((?:[^()\n]|\([^()\n]*\))+)`;
export const INK_BACKGROUND_LINE = new RegExp(String.raw`^!\[page background\]\((?:vault:|paperimg:)${IMAGE_PATH}\)$`);
/** A placed figure; the path is group 2. */
export const INK_FIGURE_LINE = new RegExp(String.raw`^!\[figure ([^\]]*)\]\((?:vault:|paperimg:)${IMAGE_PATH}\)$`);
