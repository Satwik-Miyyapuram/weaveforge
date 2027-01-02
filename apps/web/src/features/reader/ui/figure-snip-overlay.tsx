"use client";

import { useEffect, useRef, useState } from "react";
import { Button, CloseButton } from "@/components/button";
import { showToast } from "@/lib/toast";
import {
  computeCanvasCropRect,
  formatFigureSnipMarkdown,
  snipFilename,
  type ClientBox,
} from "../application/figure-snip";

interface SnipCapture {
  blob: Blob;
  previewUrl: string;
  pageIndex: number;
  filename: string;
}

/**
 * Interactive drag-to-snip overlay for clipping figures, tables, or equations
 * straight from any rendered PDF page canvas with auto-caption & locus backlink.
 */
export function FigureSnipOverlay({
  active,
  paperId,
  title,
  onClose,
}: {
  active: boolean;
  paperId: string | null;
  title: string | null;
  onClose: () => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragNow, setDragNow] = useState<{ x: number; y: number } | null>(null);
  const [capture, setCapture] = useState<SnipCapture | null>(null);
  const [caption, setCaption] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    const url = capture?.previewUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [capture?.previewUrl]);

  useEffect(() => {
    if (!active) {
      setDragStart(null);
      setDragNow(null);
      setCapture(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onClose]);

  if (!active) return null;

  const box: ClientBox | null =
    dragStart && dragNow
      ? {
          left: Math.min(dragStart.x, dragNow.x),
          top: Math.min(dragStart.y, dragNow.y),
          width: Math.abs(dragNow.x - dragStart.x),
          height: Math.abs(dragNow.y - dragStart.y),
        }
      : null;

  function finishDrag() {
    if (!box || box.width < 8 || box.height < 8) {
      setDragStart(null);
      setDragNow(null);
      return;
    }
    const selector = "img.pdf-reader-bitmap, canvas";
    const scope =
      overlayRef.current?.closest(".pdf-reader") ??
      overlayRef.current?.parentElement ??
      null;
    const scoped = scope
      ? Array.from(scope.querySelectorAll<HTMLImageElement | HTMLCanvasElement>(selector))
      : [];
    const rawCandidates =
      scoped.length > 0
        ? scoped
        : Array.from(document.querySelectorAll<HTMLImageElement | HTMLCanvasElement>(selector));
    const sources = rawCandidates
      .map((source) => {
        const rect = source.getBoundingClientRect();
        const natW = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
        const natH = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
        return { source, rect, natW, natH };
      })
      .filter(({ rect, natW, natH }) => rect.width > 120 && rect.height > 120 && natW > 0 && natH > 0);
    for (const { source, rect, natW, natH } of sources) {
      const crop = computeCanvasCropRect(box, rect, natW, natH);
      if (!crop) continue;
      const out = document.createElement("canvas");
      out.width = crop.sw;
      out.height = crop.sh;
      const ctx = out.getContext("2d");
      if (!ctx) {
        out.width = 0;
        out.height = 0;
        continue;
      }
      ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.sw, crop.sh);
      const pageHost = source.closest("[data-page], [data-page-number], [data-page-index]");
      const oneBased =
        pageHost?.getAttribute("data-page") ?? pageHost?.getAttribute("data-page-number");
      const zeroBased = pageHost?.getAttribute("data-page-index");
      const pageIndex = oneBased
        ? Math.max(0, Number(oneBased) - 1)
        : zeroBased
          ? Math.max(0, Number(zeroBased))
          : 0;
      const filename = snipFilename(title, pageIndex);
      out.toBlob((blob) => {
        out.width = 0;
        out.height = 0;
        if (!mountedRef.current || !activeRef.current) return;
        if (!blob) {
          showToast("Could not encode snipped figure.");
          return;
        }
        const previewUrl = URL.createObjectURL(blob);
        setCapture({ blob, previewUrl, pageIndex, filename });
        setCaption(`Figure — ${(title || "Paper").trim()} (p. ${pageIndex + 1})`);
      }, "image/png");
      setDragStart(null);
      setDragNow(null);
      return;
    }
    showToast("Drag over a rendered PDF page to snip a figure or equation.");
    setDragStart(null);
    setDragNow(null);
  }

  async function copyImage() {
    if (!capture) return;
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": capture.blob })]);
        showToast("Copied figure image to clipboard");
        return;
      }
    } catch {
      // Fall back to download if clipboard image write is restricted
    }
    downloadPng();
  }

  async function copyMarkdown() {
    if (!capture) return;
    const md = formatFigureSnipMarkdown({
      title,
      paperId,
      pageIndex: capture.pageIndex,
      imageRef: capture.filename,
      caption,
    });
    try {
      await navigator.clipboard.writeText(md);
      showToast("Copied figure Markdown + page backlink");
    } catch {
      showToast("Clipboard unavailable");
    }
  }

  function downloadPng() {
    if (!capture) return;
    const a = document.createElement("a");
    a.href = capture.previewUrl;
    a.download = capture.filename;
    a.click();
    showToast(`Downloaded ${capture.filename}`);
  }

  if (capture) {
    return (
      <div
        className="card"
        data-testid="figure-snip-preview"
        role="dialog"
        aria-label="Snipped figure preview"
        style={{
          position: "fixed",
          right: 20,
          bottom: 20,
          zIndex: 90,
          width: 380,
          maxWidth: "calc(100vw - 32px)",
          padding: 14,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          boxShadow: "0 12px 32px rgba(0,0,0,0.28)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <strong>Figure snip · p. {capture.pageIndex + 1}</strong>
          <CloseButton label="Close snip preview" onClick={onClose} />
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={capture.previewUrl}
          alt={caption}
          style={{
            width: "100%",
            maxHeight: 200,
            objectFit: "contain",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "#fff",
          }}
        />
        <input
          type="text"
          aria-label="Figure caption"
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          style={{ width: "100%" }}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Button variant="primary" size="sm" onClick={() => void copyMarkdown()}>
            Copy Markdown + backlink
          </Button>
          <Button size="sm" onClick={() => void copyImage()}>
            Copy PNG
          </Button>
          <Button variant="ghost" size="sm" onClick={downloadPng}>
            Download PNG
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={overlayRef}
      data-testid="figure-snip-overlay"
      role="region"
      aria-label="Drag to snip a PDF figure or equation"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 85,
        cursor: "crosshair",
        background: "rgba(0, 0, 0, 0.14)",
        userSelect: "none",
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDragStart({ x: e.clientX, y: e.clientY });
        setDragNow({ x: e.clientX, y: e.clientY });
      }}
      onPointerMove={(e) => {
        if (dragStart) setDragNow({ x: e.clientX, y: e.clientY });
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }
        finishDrag();
      }}
      onPointerCancel={(e) => {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        }
        setDragStart(null);
        setDragNow(null);
      }}
    >
      <div
        className="card"
        style={{
          position: "fixed",
          top: 64,
          left: "50%",
          transform: "translateX(-50%)",
          padding: "8px 14px",
          display: "flex",
          alignItems: "center",
          gap: 10,
          pointerEvents: "auto",
        }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span>Drag a box over any figure, table, or equation (Esc to cancel)</span>
        <CloseButton label="Cancel snip" onClick={onClose} />
      </div>
      {box && (
        <div
          style={{
            position: "fixed",
            left: box.left,
            top: box.top,
            width: box.width,
            height: box.height,
            border: "2px solid var(--accent, #2563eb)",
            background: "rgba(37, 99, 235, 0.12)",
            pointerEvents: "none",
          }}
        />
      )}
    </div>
  );
}
