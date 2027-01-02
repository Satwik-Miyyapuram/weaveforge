/** Keeps the reader's place across a hide and show (M8). */
import { useEffect, useRef, type RefObject } from "react";
import type { PdfReaderProps } from "./types";
import { scrollDeltaForAnchor, topPageAnchor } from "./scroll-anchor";

/** Frames the reading-place restore waits for the page boxes before giving up (~1 s). */
const RESTORE_MAX_FRAMES = 60;

export function useReadingPlace({
  containerRef,
  screenActive,
  safeUrl,
  pdf,
  pendingLocus,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  screenActive: boolean;
  safeUrl: string | null;
  pdf: unknown;
  pendingLocus: { current: PdfReaderProps["locus"] };
}): void {
  // Survives the document release: where the person was reading.
  const scrollAnchor = useRef<{ url: string; page: number; offset: number } | null>(null);

  // Track the reading place while on show. A hidden host has no boxes and reads
  // as scrolled to the top, so its scroll events must not overwrite the anchor.
  // Trailing 150 ms timer runs post-paint instead of forcing layout inside every scroll rAF.
  useEffect(() => {
    const host = containerRef.current;
    if (!host || !screenActive) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!host.getClientRects().length) return;
        const anchor = topPageAnchor(host);
        if (anchor) scrollAnchor.current = { url: safeUrl ?? "", ...anchor };
      }, 150);
    };
    host.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      host.removeEventListener("scroll", onScroll);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [containerRef, screenActive, safeUrl]);

  // After the reopen lays the pages out, or on show after a short hide that
  // kept the document, put the person back where they were.
  // Skipped while a cited locus is pending: that jump owns the position.
  useEffect(() => {
    const host = containerRef.current;
    const saved = scrollAnchor.current;
    if (!pdf || !screenActive || !host || !saved || saved.url !== (safeUrl ?? "") || pendingLocus.current) return;
    // The page boxes can land a few frames after the pdf, so look again each frame.
    let frame = 0;
    let tries = 0;
    const restore = () => {
      const page = host.querySelector<HTMLElement>(`[data-page="${saved.page}"]`);
      if (!page) {
        if (++tries < RESTORE_MAX_FRAMES) frame = requestAnimationFrame(restore);
        return;
      }
      const rel = page.getBoundingClientRect().top - host.getBoundingClientRect().top;
      host.scrollTop += scrollDeltaForAnchor(rel, saved.offset);
    };
    frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [containerRef, pendingLocus, pdf, safeUrl, screenActive]);
}
