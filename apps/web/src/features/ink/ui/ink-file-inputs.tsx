"use client";

import { memo, type RefObject } from "react";

export type InkFileHandlers = { onPageFile: (file: File) => void; onImageFile: (file: File) => void };

/**
 * The ink host's two hidden file pickers: a PDF or image that becomes a new page,
 * and an image (or PDF) that becomes a figure on the current page. The bar's
 * buttons click them through the refs; each clears its value so the same file
 * can be picked twice. Handlers come through a ref so the pickers skip the
 * host's per-pen-move renders: React 19 re-sets an input's `type` and `name`
 * on every update, a DOM mutation each move.
 */
export const InkFileInputs = memo(function InkFileInputs({
  pdfInputRef,
  imageInputRef,
  handlersRef,
}: {
  pdfInputRef: RefObject<HTMLInputElement | null>;
  imageInputRef: RefObject<HTMLInputElement | null>;
  handlersRef: RefObject<InkFileHandlers>;
}) {
  return (
    <>
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf,image/*"
        hidden
        data-ink-page-input=""
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) handlersRef.current.onPageFile(file);
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*,application/pdf,.pdf"
        hidden
        data-ink-image-input=""
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) handlersRef.current.onImageFile(file);
        }}
      />
    </>
  );
});
