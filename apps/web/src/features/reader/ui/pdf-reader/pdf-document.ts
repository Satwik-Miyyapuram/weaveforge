/** Loading pdf.js, and reading text and outline out of a document. */
import type { PdfLocus } from "@weaveforge/wasm";
import type { ReaderOutlineItem } from "../reader-outline";
import type { PdfDocument, PageText, TextItemGeometry } from "./types";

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


export async function mapOutline(
  doc: PdfDocument,
  nodes: readonly { title?: string; dest?: unknown; items?: unknown[] }[],
): Promise<ReaderOutlineItem[]> {
  const out: ReaderOutlineItem[] = [];
  for (const node of nodes) {
    let pageNumber: number | null = null;
    try {
      if (node.dest) {
        const dest =
          typeof node.dest === "string" ? await doc.getDestination(node.dest) : node.dest;
        if (Array.isArray(dest) && dest[0]) {
          const idx = await doc.getPageIndex(dest[0] as Parameters<PdfDocument["getPageIndex"]>[0]);
          pageNumber = idx + 1;
        }
      }
    } catch {
      pageNumber = null;
    }
    const children = Array.isArray(node.items)
      ? await mapOutline(doc, node.items as { title?: string; dest?: unknown; items?: unknown[] }[])
      : undefined;
    out.push({
      title: node.title?.trim() || "Untitled",
      pageNumber,
      ...(children?.length ? { items: children } : {}),
    });
  }
  return out;
}

/**
 * A pdf.js destination — a name to look up, or an explicit array — as a
 * 1-based page and the point it names when it is `/XYZ` (the only kind that
 * carries one). Anything unresolvable is `null`.
 */
export async function resolveDestination(
  doc: PdfDocument,
  dest: unknown,
): Promise<{ page: number; x?: number; y?: number } | null> {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const [ref, kind, x, y] = explicit as [unknown, { name?: string } | undefined, unknown, unknown];
    const page =
      typeof ref === "number" ? ref + 1 : ref && typeof ref === "object" ? (await doc.getPageIndex(ref as never)) + 1 : null;
    if (!page) return null;
    if (kind?.name === "XYZ") {
      return {
        page,
        ...(typeof x === "number" ? { x } : {}),
        ...(typeof y === "number" ? { y } : {}),
      };
    }
    return { page };
  } catch {
    return null;
  }
}
