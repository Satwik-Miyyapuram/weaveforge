/** Loading pdf.js, and reading text out of a document. */
import type { PdfLocus } from "@weaveforge/wasm";
import type { PageText, TextItemGeometry } from "./types";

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

export function textItemsFromContent(content: { items: readonly unknown[] }): TextItemGeometry[] {
  return content.items.flatMap((raw): TextItemGeometry[] => {
    const it = raw as Partial<TextItemGeometry>;
    if (typeof it.str !== "string" || !Array.isArray(it.transform)) return [];
    return [
      {
        str: it.str,
        hasEOL: Boolean((raw as { hasEOL?: boolean }).hasEOL),
        fontName: it.fontName,
        transform: it.transform,
        width: typeof it.width === "number" ? it.width : 0,
        height: typeof it.height === "number" ? it.height : 0,
      },
    ];
  });
}
