/** Loading pdf.js, and turning a page's text runs into searchable text. */
import type { PdfLocus } from "@weaveforge/wasm";
import type { PageText } from "./types";

/**
 * Re-exported rather than defined here: the loader is shared with the ink
 * editor's page backgrounds, and it lives in `lib` so neither feature has to
 * import the other's `ui/`.
 */
export { loadPdfLib, type PdfLib } from "@/lib/parts";

/** Per-page resolve must ignore document-scoped position offsets. */
export function pageScopedLocus(locus: PdfLocus): PdfLocus {
  return { quote: locus.quote };
}

export function buildPageText(items: readonly { str: string; hasEOL?: boolean }[]): PageText {
  let text = "";
  const ranges: PageText["items"] = [];
  items.forEach((item, index) => {
    const start = text.length;
    text += item.str;
    ranges.push({ start, end: text.length, index });
    if (item.hasEOL) text += "\n";
  });
  return { text, items: ranges };
}
