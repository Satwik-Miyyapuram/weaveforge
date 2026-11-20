/**
 * The text items of the pages near the view (P3), for the citation and find
 * overlays; any other page is read on demand through `read` and not kept.
 * A page the window lets go is cleaned up in pdf.js unless the renderer still holds its (shared) proxy.
 */
import { useEffect, useReducer, useRef, useState } from "react";
import { PageItemsWindow } from "../../application/page-items-window";
import { textItemsFromContent } from "./pdf-document";
import type { PdfDocument, TextItemGeometry } from "./types";

export function usePageItemsWindow(
  pdf: PdfDocument | null,
  first: number,
  last: number,
  rendererHolds: (pageNumber: number) => boolean = () => false,
): PageItemsWindow<TextItemGeometry> | null {
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const [held, setHeld] = useState<PageItemsWindow<TextItemGeometry> | null>(null);
  // Read at release time, so the window is not rebuilt when the predicate changes.
  const holdsRef = useRef(rendererHolds);
  holdsRef.current = rendererHolds;

  useEffect(() => {
    if (!pdf) {
      setHeld(null);
      return;
    }
    const next = new PageItemsWindow<TextItemGeometry>(
      async (n) => textItemsFromContent(await (await pdf.getPage(n)).getTextContent()),
      changed,
      (n) => {
        if (holdsRef.current(n)) return;
        void pdf
          .getPage(n)
          .then((page) => page.cleanup())
          .catch(() => {
            /* a destroyed document has nothing left to free */
          });
      },
    );
    setHeld(next);
    return () => next.dispose();
  }, [pdf]);

  useEffect(() => {
    held?.show(first, last);
  }, [held, first, last]);

  return held;
}
