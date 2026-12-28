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

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(1, c)) * 255;
}

/**
 * Renders a static, band-free ambient mesh backdrop for Liquid Glass mode.
 * Computes the gradient in linear RGB and applies pre-quantization triangular-PDF
 * dithering at 1:1 CSS pixels so 8-bit displays never show contour rings, while
 * remaining static so WebView2 never flickers when compositing backdrop-filter chrome.
 */
export function GlassBackdrop() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    const probe = probeCanvas.getContext("2d", { willReadFrequently: true });
    if (!probe) return;

    const paint = () => {
      const root = document.documentElement;
      const surfaces = root.dataset.surfaces;
      const theme = root.dataset.theme ?? "";
      if (surfaces !== "glass" || EXCLUDED_THEMES.has(theme)) return;

      const w = Math.max(1, Math.min(window.innerWidth, 1920));
      const h = Math.max(1, Math.min(window.innerHeight, 1200));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const cs = getComputedStyle(root);
      const bg = resolveRgb(probe, cs.getPropertyValue("--bg").trim());
      const accent = resolveRgb(probe, cs.getPropertyValue("--accent").trim());
      const secondary = resolveRgb(
        probe,
        (cs.getPropertyValue("--s-info").trim() || cs.getPropertyValue("--s-good").trim() || cs.getPropertyValue("--accent").trim()),
      );
      const tertiary = resolveRgb(
        probe,
        (cs.getPropertyValue("--s-good").trim() || cs.getPropertyValue("--accent").trim()),
      );

      const bgL: [number, number, number] = [srgbToLinear(bg[0]), srgbToLinear(bg[1]), srgbToLinear(bg[2])];
      const aL: [number, number, number] = [srgbToLinear(accent[0]), srgbToLinear(accent[1]), srgbToLinear(accent[2])];
      const bL: [number, number, number] = [srgbToLinear(secondary[0]), srgbToLinear(secondary[1]), srgbToLinear(secondary[2])];
      const cL: [number, number, number] = [srgbToLinear(tertiary[0]), srgbToLinear(tertiary[1]), srgbToLinear(tertiary[2])];

      const isAmoled = theme === "amoled";
      const isLight = (bg[0] * 0.299 + bg[1] * 0.587 + bg[2] * 0.114) > 140;
      const wA = isAmoled ? 0.045 : isLight ? 0.14 : 0.11;
      const wB = isAmoled ? 0.035 : isLight ? 0.11 : 0.085;
      const wC = isAmoled ? 0.025 : isLight ? 0.08 : 0.06;

      const img = ctx.createImageData(w, h);
      const data = img.data;
      const invW = 1 / w;
      const invH = 1 / h;

      // Fast deterministic PRNG (xorshift32) for consistent, flicker-free triangular-PDF dither
      let seed = 0x9e3779b9;
      const nextRand = () => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) / 4294967296;
      };

      let idx = 0;
      for (let y = 0; y < h; y++) {
        const ny = y * invH;
        const dyA = (ny - 0.18) * 1.15;
        const dyB = (ny - 0.82) * 1.15;
        const dyC = (ny - 0.28) * 1.25;
        const dyA2 = dyA * dyA;
        const dyB2 = dyB * dyB;
        const dyC2 = dyC * dyC;

        for (let x = 0; x < w; x++) {
          const nx = x * invW;
          const dxA = (nx - 0.24) * 1.05;
          const dxB = (nx - 0.78) * 1.05;
          const dxC = (nx - 0.84) * 1.15;

          const dA = dxA * dxA + dyA2;
          const dB = dxB * dxB + dyB2;
          const dC = dxC * dxC + dyC2;

          // Smooth Gaussian falloff (C-infinity, no hard radial stop edges)
          const gA = Math.exp(-dA * 2.1) * wA;
          const gB = Math.exp(-dB * 2.0) * wB;
          const gC = Math.exp(-dC * 2.4) * wC;
          const total = gA + gB + gC;
          const baseW = Math.max(0, 1 - total);

          const rL = bgL[0] * baseW + aL[0] * gA + bL[0] * gB + cL[0] * gC;
          const gL = bgL[1] * baseW + aL[1] * gA + bL[1] * gB + cL[1] * gC;
          const bLin = bgL[2] * baseW + aL[2] * gA + bL[2] * gB + cL[2] * gC;

          // Triangular-PDF dither in [-1.1, +1.1] LSB before 8-bit quantization
          const dither = (nextRand() - nextRand()) * 1.1;

          data[idx] = Math.round(linearToSrgb(rL) + dither);
          data[idx + 1] = Math.round(linearToSrgb(gL) + dither);
          data[idx + 2] = Math.round(linearToSrgb(bLin) + dither);
          data[idx + 3] = 255;
          idx += 4;
        }
      }

      ctx.putImageData(img, 0, 0);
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

    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(schedulePaint, 120);
    };
    window.addEventListener("resize", onResize, { passive: true });

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return <canvas ref={canvasRef} className="glass-drift" aria-hidden="true" />;
}
