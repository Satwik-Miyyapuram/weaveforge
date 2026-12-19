"use client";

/**
 * Static ink page: its ink is SVG (`InkPageInk`), drawn only near the viewport.
 * Not a canvas: an accelerated canvas is its own GPU layer, and every layer
 * painted over it (the live sheet, the toolbar, the nav) is lifted to one too.
 */

import { memo, useEffect, useRef, useState, type MouseEvent } from "react";
import type { FigureGeometry, InkStroke } from "@weaveforge/core";
import type { InkPalette } from "../render/parts-1";
import type { WikilinkResolver } from "@/components/markdown/markdown";
import { InkFigures } from "./ink-figures";
import { InkPageInk } from "./ink-page-ink";
import { InkSheetTextUnderlay, inkSheetRuleStyle } from "./ink-sheet-underlay";

export interface InkPageStaticProps {
  /** 0-based page index. */
  index: number;
  /** Page size in page units (0.1 mm). */
  pageSize: { width: number; height: number };
  /** Fit scale: CSS pixels per page unit. */
  scale: number;
  /** Paper rule name. */
  paper: string;
  /** Background image URL, if any. */
  backgroundUrl?: string | null;
  /** Figures placed on this page. */
  figures?: readonly FigureGeometry[];
  /** Map of figure paths to object/blob URLs. */
  figureUrls?: ReadonlyMap<string, string>;
  /** Note body text on this page (with figures and header stripped). */
  pureText?: string;
  /**
   * `vault:`/`paperimg:` src → a fetchable URL, or null to drop the image.
   * A stable identity, so the underlay's markdown pass is not re-run — and its
   * mermaid upgrades thrown away — every time a fetch lands.
   */
  resolveImageSrc?: (src: string) => string | null;
  /** `[[target]]` → its link, so the sheet reads links as Read mode does. */
  resolveWikilink?: WikilinkResolver;
  /** Follows a clicked `[[link]]`; without it the sheet's links take no clicks. */
  onWikilinkClick?: (event: MouseEvent<HTMLElement>) => void;
  /** Ink strokes on this page. */
  strokes?: readonly InkStroke[];
  /** Theme palette. */
  palette?: InkPalette;
  /** Callback on background load error. */
  onLoadError?: () => void;
  /** The live page sits over this one and draws its ink. */
  covered?: boolean;
  /** The note is one sheet: no seam between its pages. */
  seamless?: boolean;
}

export const InkPageStatic = memo(function InkPageStatic({
  index,
  pageSize,
  scale,
  paper,
  backgroundUrl,
  figures,
  figureUrls,
  pureText,
  resolveImageSrc,
  resolveWikilink,
  onWikilinkClick,
  strokes,
  palette,
  onLoadError,
  covered,
  seamless,
}: InkPageStaticProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const root = el.closest<HTMLElement>(".ink-page-scroll");
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setNear(entry.isIntersecting);
        }
      },
      { root: root ?? null, rootMargin: "150% 0px", threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const width = Math.max(1, Math.round(pageSize.width * scale));
  const height = Math.max(1, Math.round(pageSize.height * scale));

  return (
    <div ref={rootRef} className="ink-page" data-page={index}>
      <div
        className={`ink-sheet paper-${paper}`}
        style={{ width: `${width}px`, height: `${height}px`, position: "relative", ...inkSheetRuleStyle(scale) }}
      >
        {backgroundUrl ? (
          // A plain `<img>`: `backgroundUrl` is a `blob:` URL from
          // `use-ink-sheet-images.ts`, made and revoked in this tab, which the
          // `next/image` optimizer has no route for.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="ink-ghost-image"
            src={backgroundUrl}
            alt=""
            draggable={false}
            onError={onLoadError}
          />
        ) : null}
        {figures && figures.length > 0 ? (
          <InkFigures
            figures={figures}
            scale={scale}
            imageUrls={figureUrls ?? new Map()}
          />
        ) : null}
        {/* After the figures, so typed text is not hidden under one (DA-101). */}
        {pureText ? (
          <InkSheetTextUnderlay
            text={pureText}
            scale={scale}
            resolveImageSrc={resolveImageSrc}
            resolveWikilink={resolveWikilink}
            onWikilinkClick={onWikilinkClick}
          />
        ) : null}
        {/* The live sheet draws a covered page's ink itself. */}
        {near && !covered ? (
          <InkPageInk strokes={strokes} pageSize={pageSize} scale={scale} palette={palette} />
        ) : null}
        <span className="ink-ghost-label">{index + 1}</span>
      </div>
      <InkPageBreak index={index} width={width} seamless={seamless} />
    </div>
  );
});

/**
 * The dashed seam above every page after the first, with its number just
 * below, under the ink. As wide as the sheet, not the pane. The live sheet
 * draws one too, since it covers its page's static copy and that seam. A
 * one-sheet note cuts pages only when printed, so its seam is a helper line
 * drawn over the ink, to show where the cut will fall.
 */
export function InkPageBreak({ index, width, seamless }: { index: number; width: number; seamless?: boolean }) {
  if (index === 0) return null;
  return (
    <div
      className={seamless ? "ink-page-break is-overlay" : "ink-page-break"}
      aria-hidden="true"
      style={{ width: `${width}px` }}
    >
      <span className="ink-page-break-label">{`Page ${index + 1}`}</span>
    </div>
  );
}
