/**
 * The text items of the pages near the view (P3), for the citation and find
 * overlays; any other page is read on demand through `read` and not kept.
 */
import { useEffect, useReducer, useState } from "react";
import { PageItemsWindow } from "../../application/page-items-window";
import { textItemsFromContent } from "./pdf-document";
import type { PdfDocument, TextItemGeometry } from "./types";

export function usePageItemsWindow(
  pdf: PdfDocument | null,
  first: number,
  last: number,
): PageItemsWindow<TextItemGeometry> | null {
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const [held, setHeld] = useState<PageItemsWindow<TextItemGeometry> | null>(null);

  useEffect(() => {
    if (!pdf) {
      setHeld(null);
      return;
    }
    const next = new PageItemsWindow<TextItemGeometry>(
      async (n) => textItemsFromContent(await (await pdf.getPage(n)).getTextContent()),
      changed,
    );
    setHeld(next);
    return () => next.dispose();
  }, [pdf]);

  useEffect(() => {
    held?.show(first, last);
  }, [held, first, last]);

  return held;
}
