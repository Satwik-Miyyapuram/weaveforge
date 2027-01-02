/**
 * PDFium (WASM): the one PDF engine on desktop and web, outside Overleaf: page
 * rasteriser, and reader of text (the reader's text layer and find), outline
 * and links. Pages
 * are drawn with putImageData so the page canvas stays a plain
 * CPU bitmap (spike, 11 pages: GPU 193 -> 71 MB).
 */
import type { WrappedPdfiumModule } from "@embedpdf/pdfium";
import type { PdfLink, ReaderOutlineItem } from "@weaveforge/core";
import type { PageTextItem } from "@weaveforge/wasm";
import { buildTextItems, pdfFontFamily, type PdfGlyph } from "./pdf-text-items";
import type { PageBox } from "./pdf-viewport";

/** Degrees -> PDFium quarter turns (0..3). PDFium adds the page's own /Rotate. */
export function pdfiumRotate(degrees: number): number {
  return ((Math.round(degrees / 90) % 4) + 4) % 4;
}

const FPDF_ANNOT = 0x01;
const PDFACTION_URI = 3;
/** The schemes pdf.js lets a link open; any other URI (javascript:, file:) is dropped. */
const LINK_PROTOCOLS = new Set(["http:", "https:", "ftp:", "mailto:", "tel:"]);
/** PDFium writes BGRA; this flag makes it RGBA, which ImageData wants. */
const FPDF_REVERSE_BYTE_ORDER = 0x10;

let modulePromise: Promise<WrappedPdfiumModule> | null = null;
/** Documents open on the module; at zero (with no batch holds) its heap (which never shrinks) is let go. */
let openDocuments = 0;
/** Active batch holds (e.g. library PDF indexing) keeping one module alive across sequential docs. */
let batchHolds = 0;

function releasePdfiumIfIdle(): void {
  if (openDocuments > 0 || batchHolds > 0) return;
  modulePromise = null;
}

/**
 * Keep the PDFium WASM module loaded across a sequential batch of `readWithPdfium`
 * calls (such as indexing a library of PDFs) instead of re-fetching and recompiling
 * the 4.6 MB WASM module for every paper. Call the returned disposer when the batch
 * finishes to release the cached module reference so its linear memory can be GC'd.
 */
export function retainPdfium(): () => void {
  batchHolds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    batchHolds = Math.max(0, batchHolds - 1);
    releasePdfiumIfIdle();
  };
}

/**
 * The debug build hooks warning getters (`asm`, `buffer`, library symbols) on
 * globalThis. Their closures hold the module's scope, so its heap would outlive
 * the module; only accessors this init added are removed.
 */
function dropAddedGlobalAccessors(before: Set<string>): void {
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (before.has(key)) continue;
    const d = Object.getOwnPropertyDescriptor(globalThis, key);
    if (d?.get && d.configurable) delete (globalThis as Record<string, unknown>)[key];
  }
}

/** The 4.6 MB WASM is fetched on the first PDFium open, and again after the last document closed. */
export function loadPdfium(
  loadWasm: () => Promise<ArrayBuffer> = () => fetch("/pdfium.wasm").then((r) => r.arrayBuffer()),
  importLib: () => Promise<typeof import("@embedpdf/pdfium")> = () => import("@embedpdf/pdfium"),
): Promise<WrappedPdfiumModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const [{ init }, wasmBinary] = await Promise.all([importLib(), loadWasm()]);
      const before = new Set(Object.getOwnPropertyNames(globalThis));
      const m = await init({ wasmBinary });
      dropAddedGlobalAccessors(before);
      m.PDFiumExt_Init();
      return m;
    })();
    // A failed load is retried on the next open, not kept until a reload.
    modulePromise.catch(() => {
      modulePromise = null;
    });
  }
  return modulePromise;
}

export interface PdfiumDocument {
  /**
   * Hands `use` the RGBA pixels of one page at `width` x `height` device pixels, on white.
   * They live in the WASM heap, so they are valid only during the call.
   */
  renderPage(
    pageIndex: number,
    width: number,
    height: number,
    degrees: number,
    paint: (pixels: Uint8ClampedArray<ArrayBuffer>) => void,
  ): void;
  pageCount(): number;
  /** One page's box (its crop box within its media box) and its /Rotate in degrees. */
  pageBox(pageIndex: number): { view: PageBox; rotate: number };
  /** One page's text, a newline between lines. */
  pageText(pageIndex: number): string;
  /**
   * One page's text as pdf.js 4.10 gave it (`buildTextItems`): runs of a line
   * in one font, a `" "` item at a wide gap, `hasEOL` where the line ends.
   * `transform` is the font matrix at the run's baseline origin,
   * `[size·a, size·b, size·c, size·d, x, y]` in PDF user space, and `width` its
   * length along the baseline.
   */
  pageTextItems(pageIndex: number): PageTextItem[];
  /** The document's /Info Title, when it has a non-empty one. */
  title(): string | undefined;
  /** The bookmarks; a bookmark whose destination does not resolve has a null page. */
  outline(): ReaderOutlineItem[];
  /**
   * One page's `/Link` annotations that lead somewhere: a web URL, or a page
   * (and the point an `/XYZ` destination names) with the destination's name
   * when it has one. Rects are in PDF user space, normalised.
   */
  pageLinks(pageIndex: number): PdfLink[];
  close(): void;
}

function heap(m: WrappedPdfiumModule): Uint8Array {
  const pdfium = m.pdfium as unknown as { HEAPU8?: Uint8Array; wasmExports: { memory: WebAssembly.Memory } };
  return pdfium.HEAPU8 ?? new Uint8Array(pdfium.wasmExports.memory.buffer);
}

/** Null when PDFium cannot parse the bytes. */
export function openPdfiumDocument(m: WrappedPdfiumModule, bytes: Uint8Array): PdfiumDocument | null {
  const ptr = m.pdfium.wasmExports.malloc(bytes.length);
  heap(m).set(bytes, ptr);
  const doc = m.FPDF_LoadMemDocument(ptr, bytes.length, "");
  if (!doc) {
    m.pdfium.wasmExports.free(ptr);
    return null;
  }
  let open = true;
  openDocuments++;
  const loadPage = (pageIndex: number): number => {
    if (!open) throw new Error("PDFium document is closed");
    const page = m.FPDF_LoadPage(doc, pageIndex);
    if (!page) throw new Error(`PDFium could not load page ${pageIndex + 1}`);
    return page;
  };
  /** Reads a UTF-16LE string of `bytes` bytes (terminator included) that `write` puts at a buffer. */
  const utf16 = (bytes: number, write: (buffer: number) => void): string => {
    if (bytes <= 2) return "";
    const buffer = m.pdfium.wasmExports.malloc(bytes);
    try {
      write(buffer);
      return m.pdfium.UTF16ToString(buffer);
    } finally {
      m.pdfium.wasmExports.free(buffer);
    }
  };
  const view = () => new DataView(heap(m).buffer);
  /** Runs `withPtr` with `bytes` of zeroed scratch memory. */
  const scratch = <T>(bytes: number, withPtr: (ptr: number) => T): T => {
    const ptr = m.pdfium.wasmExports.malloc(bytes);
    try {
      heap(m).fill(0, ptr, ptr + bytes);
      return withPtr(ptr);
    } finally {
      m.pdfium.wasmExports.free(ptr);
    }
  };
  /**
   * The glyphs of a page's text in content order, for `buildTextItems`. Skips
   * what PDFium made up (the spaces and line breaks it puts between words and
   * lines), which pdf.js never saw. `p` is 64 bytes of scratch memory.
   */
  const textGlyphs = function* (text: number, p: number): Generator<PdfGlyph> {
    let lastFont = { name: "", flags: -1, family: "sans-serif" };
    for (let i = 0, count = m.FPDFText_CountChars(text); i < count; i++) {
      const code = m.FPDFText_GetUnicode(text, i);
      if (!code || m.FPDFText_IsGenerated(text, i) === 1) continue;
      // PDFium marks a hyphen that breaks a word at a line end as 2.
      const ch = code === 2 ? "-" : String.fromCodePoint(code);
      const bytes = m.FPDFText_GetFontInfo(text, i, 0, 0, p + 56);
      const name = bytes <= 1 ? "" : scratch(bytes, (buffer) => {
        m.FPDFText_GetFontInfo(text, i, buffer, bytes, 0);
        return new TextDecoder().decode(heap(m).subarray(buffer, buffer + bytes - 1));
      });
      let v = view();
      const flags = v.getInt32(p + 56, true);
      if (name !== lastFont.name || flags !== lastFont.flags) lastFont = { name, flags, family: pdfFontFamily(name, flags) };
      // Origin (two doubles), matrix (six floats), loose box (left, top, right, bottom).
      m.FPDFText_GetCharOrigin(text, i, p, p + 8);
      m.FPDFText_GetMatrix(text, i, p + 16);
      const looseBox = m.FPDFText_GetLooseCharBox(text, i, p + 40);
      v = view();
      const x = v.getFloat64(p, true);
      const y = v.getFloat64(p + 8, true);
      const [a, b, c, d] = [16, 20, 24, 28].map((o) => v.getFloat32(p + o, true)) as [number, number, number, number];
      // The advance reaches the far edge of the glyph's loose box along the baseline.
      const turn = Math.hypot(a, b) || 1;
      const ux = a / turn;
      const uy = b / turn;
      let advance = 0;
      if (looseBox) {
        const [l, t, r, bottom] = [40, 44, 48, 52].map((o) => v.getFloat32(p + o, true)) as [number, number, number, number];
        for (const [cx, cy] of [[l, bottom], [r, bottom], [l, t], [r, t]] as const) advance = Math.max(advance, (cx - x) * ux + (cy - y) * uy);
      }
      yield {
        ch,
        fontName: name,
        fontSize: m.FPDFText_GetFontSize(text, i),
        fontFamily: lastFont.family,
        matrix: [a, b, c, d],
        x,
        y,
        endX: x + advance * ux,
        endY: y + advance * uy,
      };
    }
  };
  const destination = (dest: number): PdfLink["dest"] | undefined => {
    const pageIndex = m.FPDFDest_GetDestPageIndex(doc, dest);
    if (pageIndex < 0) return undefined;
    return scratch(24, (p) => {
      // hasX, hasY, hasZoom (FPDF_BOOL), then x, y, zoom (float); true only for /XYZ.
      if (!m.FPDFDest_GetLocationInPage(dest, p, p + 4, p + 8, p + 12, p + 16, p + 20)) return { page: pageIndex + 1 };
      const v = view();
      return {
        page: pageIndex + 1,
        ...(v.getInt32(p, true) ? { x: v.getFloat32(p + 12, true) } : {}),
        ...(v.getInt32(p + 4, true) ? { y: v.getFloat32(p + 16, true) } : {}),
      };
    });
  };
  /**
   * Each named destination's name, keyed by its destination handle: PDFium
   * resolves a link's name to the same handle but does not say the name.
   * Built on the first link that needs it.
   */
  let names: Map<number, string> | undefined;
  const destName = (dest: number): string | undefined => {
    if (!names) {
      const found = new Map<number, string>();
      scratch(4, (len) => {
        for (let i = 0, count = m.FPDF_CountNamedDests(doc); i < count; i++) {
          view().setInt32(len, 0, true);
          const handle = m.FPDF_GetNamedDest(doc, i, 0, len);
          const bytes = view().getInt32(len, true);
          if (!handle || found.has(handle)) continue;
          const name = utf16(bytes, (buffer) => {
            view().setInt32(len, bytes, true);
            m.FPDF_GetNamedDest(doc, i, buffer, len);
          });
          if (name) found.set(handle, name);
        }
      });
      names = found;
    }
    return names.get(dest);
  };
  const linkUrl = (action: number): string | undefined => {
    const bytes = m.FPDFAction_GetURIPath(doc, action, 0, 0);
    if (bytes <= 1) return undefined;
    const raw = scratch(bytes, (buffer) => {
      m.FPDFAction_GetURIPath(doc, action, buffer, bytes);
      return new TextDecoder("latin1").decode(heap(m).subarray(buffer, buffer + bytes - 1));
    });
    try {
      return LINK_PROTOCOLS.has(new URL(raw).protocol) ? raw : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    renderPage(pageIndex, width, height, degrees, paint) {
      const page = loadPage(pageIndex);
      let bitmap = 0;
      try {
        bitmap = m.FPDFBitmap_Create(width, height, 1);
        if (!bitmap) throw new Error(`PDFium failed to allocate ${width}x${height} bitmap for page ${pageIndex + 1}`);
        m.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
        m.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, pdfiumRotate(degrees), FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
        const buffer = m.FPDFBitmap_GetBuffer(bitmap);
        paint(new Uint8ClampedArray(heap(m).buffer as ArrayBuffer, buffer, width * height * 4));
      } finally {
        if (bitmap) m.FPDFBitmap_Destroy(bitmap);
        m.FPDF_ClosePage(page);
      }
    },
    pageCount() {
      if (!open) throw new Error("PDFium document is closed");
      return m.FPDF_GetPageCount(doc);
    },
    pageBox(pageIndex) {
      const page = loadPage(pageIndex);
      try {
        const rotate = m.FPDFPage_GetRotation(page) * 90;
        // FS_RECTF: left, top, right, bottom.
        return scratch(16, (p) => {
          if (!m.FPDF_GetPageBoundingBox(page, p)) throw new Error(`PDFium could not read page ${pageIndex + 1}'s box`);
          const v = view();
          const [l, t, r, b] = [0, 4, 8, 12].map((o) => v.getFloat32(p + o, true)) as PageBox;
          return { view: [Math.min(l, r), Math.min(t, b), Math.max(l, r), Math.max(t, b)] as PageBox, rotate };
        });
      } finally {
        m.FPDF_ClosePage(page);
      }
    },
    pageText(pageIndex) {
      const page = loadPage(pageIndex);
      let text = 0;
      try {
        text = m.FPDFText_LoadPage(page);
        if (!text) return "";
        const chars = m.FPDFText_CountChars(text);
        const raw = utf16((chars + 1) * 2, (buffer) => m.FPDFText_GetText(text, 0, chars, buffer));
        return raw.replace(/\r\n?/g, "\n");
      } finally {
        if (text) m.FPDFText_ClosePage(text);
        m.FPDF_ClosePage(page);
      }
    },
    pageTextItems(pageIndex) {
      const page = loadPage(pageIndex);
      let text = 0;
      try {
        text = m.FPDFText_LoadPage(page);
        if (!text) return [];
        return scratch(64, (p) => buildTextItems(textGlyphs(text, p)));
      } finally {
        if (text) m.FPDFText_ClosePage(text);
        m.FPDF_ClosePage(page);
      }
    },
    title() {
      if (!open) throw new Error("PDFium document is closed");
      const bytes = m.FPDF_GetMetaText(doc, "Title", 0, 0);
      return utf16(bytes, (buffer) => m.FPDF_GetMetaText(doc, "Title", buffer, bytes)) || undefined;
    },
    outline() {
      if (!open) throw new Error("PDFium document is closed");
      // A malformed outline can loop back on itself; each bookmark is read once.
      const seen = new Set<number>();
      const walk = (first: number): ReaderOutlineItem[] => {
        const out: ReaderOutlineItem[] = [];
        for (let b = first; b && !seen.has(b); b = m.FPDFBookmark_GetNextSibling(doc, b)) {
          seen.add(b);
          const bytes = m.FPDFBookmark_GetTitle(b, 0, 0);
          const title = utf16(bytes, (buffer) => m.FPDFBookmark_GetTitle(b, buffer, bytes)).trim() || "Untitled";
          const action = m.FPDFBookmark_GetAction(b);
          const dest = m.FPDFBookmark_GetDest(doc, b) || (action ? m.FPDFAction_GetDest(doc, action) : 0);
          const items = walk(m.FPDFBookmark_GetFirstChild(doc, b));
          out.push({ title, pageNumber: (dest && destination(dest)?.page) || null, ...(items.length ? { items } : {}) });
        }
        return out;
      };
      return walk(m.FPDFBookmark_GetFirstChild(doc, 0));
    },
    pageLinks(pageIndex) {
      const page = loadPage(pageIndex);
      try {
        // Start position, link handle, then the FS_RECTF (left, top, right, bottom).
        return scratch(24, (p) => {
          const links: PdfLink[] = [];
          while (m.FPDFLink_Enumerate(page, p, p + 4)) {
            const link = view().getInt32(p + 4, true);
            if (!m.FPDFLink_GetAnnotRect(link, p + 8)) continue;
            const v = view();
            const [l, t, r, b] = [0, 4, 8, 12].map((o) => v.getFloat32(p + 8 + o, true)) as [number, number, number, number];
            const rect: PdfLink["rect"] = [Math.min(l, r), Math.min(t, b), Math.max(l, r), Math.max(t, b)];
            const action = m.FPDFLink_GetAction(link);
            if (action && m.FPDFAction_GetType(action) === PDFACTION_URI) {
              const url = linkUrl(action);
              if (url) links.push({ rect, url });
              continue;
            }
            // A `/Dest` on the link, else its GoTo action's.
            const dest = m.FPDFLink_GetDest(doc, link);
            if (!dest) continue;
            const to = destination(dest);
            const name = destName(dest);
            if (to || name) links.push({ rect, ...(to ? { dest: to } : {}), ...(name ? { destName: name } : {}) });
          }
          return links;
        });
      } finally {
        m.FPDF_ClosePage(page);
      }
    },
    close() {
      if (!open) return;
      open = false;
      m.FPDF_CloseDocument(doc);
      m.pdfium.wasmExports.free(ptr);
      openDocuments = Math.max(0, openDocuments - 1);
      releasePdfiumIfIdle();
    },
  };
}

/** Paints one page into `ctx` at device pixels; putImageData ignores the transform. */
export function paintPdfiumPage(
  doc: PdfiumDocument,
  ctx: CanvasRenderingContext2D,
  pageIndex: number,
  width: number,
  height: number,
  degrees: number,
): void {
  doc.renderPage(pageIndex, width, height, degrees, (pixels) => ctx.putImageData(new ImageData(pixels, width, height), 0, 0));
}

/** Opens `bytes`, hands the document to `read` and closes it; null when PDFium cannot parse them. */
export async function readWithPdfium<T>(bytes: Uint8Array, read: (doc: PdfiumDocument) => T): Promise<T | null> {
  const doc = openPdfiumDocument(await loadPdfium(), bytes);
  if (!doc) return null;
  try {
    return read(doc);
  } finally {
    doc.close();
  }
}
