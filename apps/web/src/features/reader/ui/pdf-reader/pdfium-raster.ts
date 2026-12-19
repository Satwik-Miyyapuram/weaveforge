/**
 * PDFium (WASM) page rasteriser, the desktop default since 0.9.8 (6b).
 * pdf.js still loads every document for text, links, find and annotations;
 * only the page bitmap comes from PDFium, drawn with putImageData into the
 * offscreen scratch canvas (spike, 11 pages: GPU 193 -> 71 MB); the page
 * itself shows it as an <img> (page-bitmap.ts).
 */
import type { WrappedPdfiumModule } from "@embedpdf/pdfium";

import { desktop } from "@/lib/desktop/desktop-bridge";

export type PdfEngine = "pdfium" | "pdfjs";

/**
 * PDFium on desktop (the WASM ships with the app), pdf.js on the web (no 4.6 MB
 * download per device). `wf:pdfEngine` = "pdfium" or "pdfjs" overrides either.
 */
export function readPdfEngine(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
  isDesktop: boolean = desktop() !== null,
): PdfEngine {
  let stored: string | null = null;
  try {
    stored = storage?.getItem("wf:pdfEngine") ?? null;
  } catch {
    // Storage denied: the default below.
  }
  if (stored === "pdfium" || stored === "pdfjs") return stored;
  return isDesktop ? "pdfium" : "pdfjs";
}

/** Degrees -> PDFium quarter turns (0..3). PDFium adds the page's own /Rotate. */
export function pdfiumRotate(degrees: number): number {
  return ((Math.round(degrees / 90) % 4) + 4) % 4;
}

const FPDF_ANNOT = 0x01;
/** PDFium writes BGRA; this flag makes it RGBA, which ImageData wants. */
const FPDF_REVERSE_BYTE_ORDER = 0x10;

let modulePromise: Promise<WrappedPdfiumModule> | null = null;
/** Documents open on the module; at zero its heap (which never shrinks) is let go. */
let openDocuments = 0;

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
  return {
    renderPage(pageIndex, width, height, degrees, paint) {
      if (!open) throw new Error("PDFium document is closed");
      const page = m.FPDF_LoadPage(doc, pageIndex);
      if (!page) throw new Error(`PDFium could not load page ${pageIndex + 1}`);
      const bitmap = m.FPDFBitmap_Create(width, height, 1);
      try {
        m.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
        m.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, pdfiumRotate(degrees), FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
        const buffer = m.FPDFBitmap_GetBuffer(bitmap);
        paint(new Uint8ClampedArray(heap(m).buffer as ArrayBuffer, buffer, width * height * 4));
      } finally {
        m.FPDFBitmap_Destroy(bitmap);
        m.FPDF_ClosePage(page);
      }
    },
    close() {
      if (!open) return;
      open = false;
      m.FPDF_CloseDocument(doc);
      m.pdfium.wasmExports.free(ptr);
      if (--openDocuments === 0) modulePromise = null;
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
