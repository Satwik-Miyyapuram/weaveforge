"use client";

import { useEffect, useRef } from "react";

const EXCLUDED_THEMES = new Set(["brutal", "brutal-dark", "crt", "contrast"]);

function resolveRgb(probe: CanvasRenderingContext2D, cssColor: string): [number, number, number] {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000000";
  probe.fillStyle = cssColor || "#000000";
  probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data;
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
}

function paintBlob(
  canvas: HTMLCanvasElement,
  rgb: [number, number, number],
  peakAlpha: number,
  seedInit: number,
) {
  const size = 512;
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const img = ctx.createImageData(size, size);
  const data = img.data;
  const half = size * 0.5;
  const invHalf = 1 / half;
  const [r, g, b] = rgb;

  let seed = seedInit;
  const nextRand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };

  let idx = 0;
  for (let y = 0; y < size; y++) {
    const dy = (y - half + 0.5) * invHalf;
    const dy2 = dy * dy;
    for (let x = 0; x < size; x++) {
      const dx = (x - half + 0.5) * invHalf;
      const r2 = dx * dx + dy2;
      if (r2 >= 1) {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      } else {
        // C2-smooth compact radial falloff: reaches exact 0 at r = 1
        // so the rest of the viewport stays 100% pure theme --bg (pure #000 in AMOLED).
        const t = 1 - r2;
        const falloff = t * t * t;
        const dither = (nextRand() - nextRand()) * 1.25;
        const a = Math.max(0, Math.min(255, Math.round(falloff * peakAlpha * 255 + dither)));
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = a;
      }
      idx += 4;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function zeroCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  if (canvas.width !== 0) canvas.width = 0;
  if (canvas.height !== 0) canvas.height = 0;
}

/**
 * Renders three soft, pre-dithered translucent blobs that drift slowly over
 * the theme's untouched default --bg (pure #000000 in AMOLED).
 * Each blob is rasterized once per theme change with triangular-PDF alpha
 * dithering and animated via GPU transform only (zero filter: blur() flicker).
 */
export function GlassBackdrop() {
  const blobARef = useRef<HTMLCanvasElement | null>(null);
  const blobBRef = useRef<HTMLCanvasElement | null>(null);
  const blobCRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    const probe = probeCanvas.getContext("2d", { willReadFrequently: true });
    if (!probe) {
      zeroCanvas(probeCanvas);
      return;
    }

    const clearBlobs = () => {
      zeroCanvas(blobARef.current);
      zeroCanvas(blobBRef.current);
      zeroCanvas(blobCRef.current);
    };

    const paint = () => {
      const root = document.documentElement;
      const surfaces = root.dataset.surfaces;
      const theme = root.dataset.theme ?? "";
      if (surfaces !== "glass" || EXCLUDED_THEMES.has(theme)) {
        clearBlobs();
        return;
      }

      const cs = getComputedStyle(root);
      const bg = resolveRgb(probe, cs.getPropertyValue("--bg").trim());
      const accent = resolveRgb(probe, cs.getPropertyValue("--accent").trim());
      const info = resolveRgb(
        probe,
        cs.getPropertyValue("--s-info").trim() || cs.getPropertyValue("--accent").trim(),
      );
      const good = resolveRgb(
        probe,
        cs.getPropertyValue("--s-good").trim() || cs.getPropertyValue("--accent").trim(),
      );

      const isAmoled = theme === "amoled";
      const isLight = (bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114) > 140;
      const peakA = isAmoled ? 0.14 : isLight ? 0.20 : 0.17;
      const peakB = isAmoled ? 0.11 : isLight ? 0.17 : 0.14;
      const peakC = isAmoled ? 0.09 : isLight ? 0.14 : 0.11;

      if (blobARef.current) paintBlob(blobARef.current, accent, peakA, 0x9e3779b9);
      if (blobBRef.current) paintBlob(blobBRef.current, info, peakB, 0x85ebca6b);
      if (blobCRef.current) paintBlob(blobCRef.current, good, peakC, 0xc2b2ae35);
    };

    let raf = 0;
    const schedulePaint = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(paint);
    };

    schedulePaint();

    const observer = new MutationObserver(schedulePaint);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-surfaces", "style"],
    });

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      clearBlobs();
      zeroCanvas(probeCanvas);
    };
  }, []);

  return (
    <div className="glass-drift" aria-hidden="true">
      <canvas ref={blobARef} width={0} height={0} className="glass-blob glass-blob--a" />
      <canvas ref={blobBRef} width={0} height={0} className="glass-blob glass-blob--b" />
      <canvas ref={blobCRef} width={0} height={0} className="glass-blob glass-blob--c" />
    </div>
  );
}
