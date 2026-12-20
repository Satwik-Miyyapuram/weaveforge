/** Turning a page's text runs into searchable text. */
import type { PdfLocus } from "@weaveforge/wasm";
import type { PageText } from "./types";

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
