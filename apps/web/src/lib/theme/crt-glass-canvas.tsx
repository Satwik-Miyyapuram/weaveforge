"use client";

import { useEffect, useRef } from "react";

/**
 * The CRT scanlines and vignette over the whole app, drawn into one small
 * canvas that the GPU stretches over the window.
 *
 * As a CSS gradient on a fixed overlay the glass cost a window of raster
 * tiles plus their GPU copies (about 50 MB at 1.5x). A canvas is composited as
 * one texture at its own backing size, so it is drawn at full height (the
 * lines are per device row) but an eighth of the width: the glass is the same
 * along a row except for the vignette, which stretches without a seam.
 * brutal.css decides when it shows.
 */

/** Device pixels per canvas column. */
export const GLASS_X_DIVISOR = 8;

/**
 * Whether device row `row` is a scanline: the CSS this replaced painted 1 CSS
 * px of line in every 3, so a row is a line when its centre falls there.
 * Sampling whole rows keeps the lines as dark as the gradient was.
 */
export function isScanlineRow(row: number, dpr: number): boolean {
  return ((row + 0.5) / dpr) % 3 < 1;
}

/** Paints the vignette, then the lines, into a `width` x `height` canvas. */
export function drawGlass(g: CanvasRenderingContext2D, width: number, height: number, dpr: number): void {
  g.clearRect(0, 0, width, height);
  // An ellipse at the centre reaching the corners, as `radial-gradient(ellipse at center)`.
  g.save();
  g.translate(width / 2, height / 2);
  g.scale((width / 2) * Math.SQRT2, (height / 2) * Math.SQRT2);
  const vignette = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  vignette.addColorStop(0.6, "rgba(43, 34, 43, 0)");
  vignette.addColorStop(1, "rgba(43, 34, 43, 0.18)");
  g.fillStyle = vignette;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
  g.fillStyle = "rgba(43, 34, 43, 0.06)";
  for (let row = 0; row < height; row++) if (isScanlineRow(row, dpr)) g.fillRect(0, row, width, 1);
}

/** A strip's place on the window, in CSS px. */
export interface GlassStrip {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The backing size of a strip's canvas: its part of the window glass, at the glass's own scale. */
export function glassSliceSize(strip: GlassStrip, dpr: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round((strip.width * dpr) / GLASS_X_DIVISOR)),
    height: Math.max(1, Math.round(strip.height * dpr)),
  };
}

/**
 * Paints a strip's slice of the window glass (`viewWidth` x `viewHeight` CSS px):
 * the whole glass, shifted so the strip's corner is the canvas's. The lines stay
 * on the window's device rows, so the strips read as one sheet.
 */
export function drawGlassSlice(
  g: CanvasRenderingContext2D,
  strip: GlassStrip,
  viewWidth: number,
  viewHeight: number,
  dpr: number,
): void {
  g.save();
  g.translate(-Math.round((strip.left * dpr) / GLASS_X_DIVISOR), -Math.round(strip.top * dpr));
  drawGlass(
    g,
    Math.max(1, Math.round((viewWidth * dpr) / GLASS_X_DIVISOR)),
    Math.max(1, Math.round(viewHeight * dpr)),
    dpr,
  );
  g.restore();
}

/**
 * The overlay's backing size: the window's glass while brutal.css shows it,
 * else 0 x 0 so a hidden overlay (other themes, scanlines off) holds no pixels.
 */
export function glassBackingSize(
  shown: boolean,
  viewWidth: number,
  viewHeight: number,
  dpr: number,
): { width: number; height: number } {
  if (!shown) return { width: 0, height: 0 };
  return {
    width: Math.max(1, Math.round((viewWidth * dpr) / GLASS_X_DIVISOR)),
    height: Math.max(1, Math.round(viewHeight * dpr)),
  };
}

export function CrtGlass() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let dprQuery: MediaQueryList | null = null;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const shown = getComputedStyle(canvas).display !== "none";
      const { width, height } = glassBackingSize(shown, window.innerWidth, window.innerHeight, dpr);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const g = shown ? canvas.getContext("2d") : null;
      if (g) drawGlass(g, width, height, dpr);
      // A zoom or a move to another screen changes the ratio without always resizing.
      dprQuery?.removeEventListener("change", draw);
      dprQuery = window.matchMedia(`(resolution: ${dpr}dppx)`);
      dprQuery.addEventListener("change", draw);
    };
    draw();
    window.addEventListener("resize", draw);
    // A theme or scanlines switch shows or hides the overlay without a resize, and
    // `body:has(.ink-canvas) .crt-glass { display: none; }` toggles visibility via DOM changes.
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(draw) : null;
    ro?.observe(canvas);
    const themeObserver = new MutationObserver(draw);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-scanlines"],
    });
    return () => {
      window.removeEventListener("resize", draw);
      dprQuery?.removeEventListener("change", draw);
      ro?.disconnect();
      themeObserver.disconnect();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, []);
  return <canvas ref={ref} className="crt-glass" aria-hidden="true" />;
}
