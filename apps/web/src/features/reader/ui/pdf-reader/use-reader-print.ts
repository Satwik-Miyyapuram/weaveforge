"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReaderAnnotation } from "@weaveforge/core";
import type { ReaderPrintNote, ReaderPrintPage } from "@weaveforge/wasm";

import { readyCore } from "@/lib/rust-core";
import { HIGHLIGHTER_ALPHA } from "@/features/ink/render/canvas-renderer";
import { layoutMarginNotes } from "../../application/parts-2";
import { paintPdfiumPage, type PdfiumDocument } from "@/lib/pdfium";
import { pageViewport } from "@/lib/pdf-viewport";

/**
 * Pixels per PDF point in a printed page: 144 dpi, sharp on paper without
 * holding a hundred megabytes of bitmaps for a long paper.
 */
const PRINT_SCALE = 2;
/** A card's assumed height at print size, for stacking; the sheet fits the rest. */
const PRINT_CARD_HEIGHT = 150;
/** What a highlight box lets through, as on screen; a highlighter stroke is the notes' (HIGHLIGHTER_ALPHA). */
const HIGHLIGHT_ALPHA = 0.35;

export interface ReaderPrintDeps {
  pdf: PdfiumDocument | null;
  numPages: number;
  rotation: number;
  contentHash: string;
  title: string;
  annotationsOn: (pageNumber: number) => readonly ReaderAnnotation[];
  fetchPicture: (path: string) => Promise<Blob>;
}

async function pictureBitmap(
  cache: Map<string, Promise<ImageBitmap | null>>,
  path: string,
  fetchPicture: (path: string) => Promise<Blob>,
): Promise<ImageBitmap | null> {
  let hit = cache.get(path);
  if (!hit) {
    hit = fetchPicture(path)
      .then((blob) => createImageBitmap(blob))
      .catch(() => null);
    cache.set(path, hit);
  }
  return hit;
}

/**
 * The reader's print: each page drawn afresh at print size with its marks
 * painted in, then laid on A4 by `readerPrintDocument` — landscape beside its
 * comments, or portrait on its own. The pages are rendered here rather than
 * copied from the screen because only the pages near the view are painted,
 * and at screen size.
 */
export function useReaderPrint(deps: ReaderPrintDeps) {
  const { pdf, numPages, rotation, contentHash, title, annotationsOn, fetchPicture } = deps;
  const [printDoc, setPrintDoc] = useState<{ title: string; html: string } | null>(null);
  const [printing, setPrinting] = useState(false);
  // Pages go to the print sheet as blob URLs, not base64 strings a third
  // larger; they are freed when the sheet closes or is replaced.
  const pageUrls = useRef<string[]>([]);
  const runIdRef = useRef(0);
  const mountedRef = useRef(true);
  const revokePageUrls = useCallback(() => {
    for (const url of pageUrls.current) URL.revokeObjectURL(url);
    pageUrls.current = [];
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
      revokePageUrls();
    };
  }, [revokePageUrls]);
  const closePrint = useCallback(() => {
    runIdRef.current += 1;
    setPrinting(false);
    setPrintDoc(null);
    revokePageUrls();
  }, [revokePageUrls]);

  const print = useCallback(
    async (withComments: boolean) => {
      if (!pdf || printing) return;
      const myRun = ++runIdRef.current;
      const isCancelled = () => runIdRef.current !== myRun;
      setPrinting(true);
      revokePageUrls();
      const pictures = new Map<string, Promise<ImageBitmap | null>>();
      const canvas = document.createElement("canvas");
      const createdUrls: string[] = [];
      let committed = false;
      try {
        const pages: ReaderPrintPage[] = [];
        for (let n = 1; n <= numPages; n += 1) {
          if (isCancelled()) return;
          const box = pdf.pageBox(n - 1);
          const base = pageViewport(box.view, { scale: 1, rotation: 0 });
          const viewport = pageViewport(box.view, { scale: PRINT_SCALE, rotation });
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          paintPdfiumPage(pdf, ctx, n - 1, canvas.width, canvas.height, rotation - box.rotate);

          const annotations = annotationsOn(n);
          const projection = {
            pageWidth: base.width,
            pageHeight: base.height,
            scale: PRINT_SCALE,
            rotation,
          };
          const { boxes, strokes } = readyCore().projectPageAnnotationGeometry({
            annotations: [...annotations],
            pageNumber: n,
            contentHash,
            ...projection,
          });
          for (const box of boxes) {
            if (box.picture) {
              const bitmap = await pictureBitmap(pictures, box.picture, fetchPicture);
              if (isCancelled()) return;
              if (!bitmap) continue;
              // `object-fit: contain`, as the page shows it.
              const fit = Math.min(box.width / bitmap.width, box.height / bitmap.height);
              const w = bitmap.width * fit;
              const h = bitmap.height * fit;
              ctx.drawImage(bitmap, box.left + (box.width - w) / 2, box.top + (box.height - h) / 2, w, h);
              continue;
            }
            ctx.save();
            ctx.fillStyle = box.color;
            if (box.underline) {
              ctx.fillRect(box.left, box.top + box.height - 2 * PRINT_SCALE, box.width, 2 * PRINT_SCALE);
            } else {
              ctx.globalAlpha = HIGHLIGHT_ALPHA;
              ctx.globalCompositeOperation = "multiply";
              ctx.fillRect(box.left, box.top, Math.max(box.width, 2), Math.max(box.height, 2));
            }
            ctx.restore();
          }
          for (const stroke of strokes) {
            const d = readyCore().strokePath(stroke.points);
            if (!d) continue;
            ctx.save();
            ctx.strokeStyle = stroke.color;
            ctx.lineWidth = stroke.width;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            if (stroke.highlighter) {
              ctx.globalAlpha = HIGHLIGHTER_ALPHA;
              ctx.globalCompositeOperation = "multiply";
            }
            ctx.stroke(new Path2D(d));
            ctx.restore();
          }

          const notes: ReaderPrintNote[] = withComments
            ? layoutMarginNotes(annotations, projection, PRINT_CARD_HEIGHT).map((note) => ({
                top: note.top,
                colour: note.annotation.color,
                quote: note.annotation.text,
                comment: note.annotation.comment,
              }))
            : [];
          const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
          if (isCancelled()) return;
          if (!blob) continue;
          const image = URL.createObjectURL(blob);
          createdUrls.push(image);
          pages.push({
            image,
            width: canvas.width,
            height: canvas.height,
            notes,
          });
        }
        if (isCancelled()) return;
        const html = readyCore().readerPrintDocument({ title, pages, withComments });
        if (isCancelled()) return;
        pageUrls.current = createdUrls;
        committed = true;
        setPrintDoc({ title, html });
      } finally {
        if (!committed) {
          for (const url of createdUrls) URL.revokeObjectURL(url);
        }
        canvas.width = 0;
        canvas.height = 0;
        for (const bitmap of await Promise.allSettled(pictures.values())) {
          if (bitmap.status === "fulfilled") bitmap.value?.close();
        }
        if (mountedRef.current && !isCancelled()) setPrinting(false);
      }
    },
    [annotationsOn, contentHash, fetchPicture, numPages, pdf, printing, revokePageUrls, rotation, title],
  );

  return { print, printing, printDoc, closePrint };
}
