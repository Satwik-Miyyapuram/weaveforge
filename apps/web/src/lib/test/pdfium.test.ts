/**
 * PDFium: rotation mapping, lazy WASM
 * load with retry, and real rendering of a tiny generated PDF.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { PageTextItem } from "@weaveforge/wasm";

import {
  loadPdfium,
  openPdfiumDocument,
  pdfiumRotate,
  retainPdfium,
} from "../pdfium";

const wasmLoader = async () => {
  const b = readFileSync(createRequire(import.meta.url).resolve("@embedpdf/pdfium/pdfium.wasm"));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

test("pdfiumRotate maps degrees to quarter turns", () => {
  assert.equal(pdfiumRotate(0), 0);
  assert.equal(pdfiumRotate(90), 1);
  assert.equal(pdfiumRotate(180), 2);
  assert.equal(pdfiumRotate(270), 3);
  assert.equal(pdfiumRotate(360), 0);
  assert.equal(pdfiumRotate(-90), 3);
  assert.equal(pdfiumRotate(450), 1);
});

// Must be the first test that touches loadPdfium: it checks the failed-load retry.
test("loadPdfium retries after a failed load", async () => {
  await assert.rejects(loadPdfium(() => Promise.reject(new Error("offline"))), /offline/);
  await new Promise((resolve) => setTimeout(resolve, 0));
});

const content = "0 0 0 rg 0 0 50 50 re f";
const pdf =
  `%PDF-1.4\n` +
  `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n` +
  `2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
  `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]/Contents 4 0 R>>endobj\n` +
  `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n` +
  `trailer<</Root 1 0 R/Size 5>>\n%%EOF\n`;
const pdfBytes = new TextEncoder().encode(pdf);

const px = (pixels: Uint8ClampedArray, x: number, y: number) =>
  Array.from(pixels.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4));

test("PDFium renders the page at rotation 0", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, pdfBytes);
  assert.ok(doc);
  try {
    let seen = 0;
    doc.renderPage(0, 100, 100, 0, (pixels) => {
      seen = pixels.length;
      assert.deepEqual(px(pixels, 10, 90), [0, 0, 0, 255]);
      assert.deepEqual(px(pixels, 90, 10), [255, 255, 255, 255]);
    });
    assert.equal(seen, 40000);
  } finally {
    doc.close();
  }
});

test("PDFium renders the page rotated 90 degrees", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, pdfBytes);
  assert.ok(doc);
  try {
    let painted = false;
    doc.renderPage(0, 100, 100, 90, (pixels) => {
      painted = true;
      assert.deepEqual(px(pixels, 10, 10), [0, 0, 0, 255]);
      assert.deepEqual(px(pixels, 90, 90), [255, 255, 255, 255]);
    });
    assert.ok(painted);
  } finally {
    doc.close();
  }
});

test("openPdfiumDocument returns null for non-PDF bytes", async () => {
  const m = await loadPdfium(wasmLoader);
  assert.equal(openPdfiumDocument(m, new TextEncoder().encode("not a pdf")), null);
});

test("close is idempotent and renderPage after close throws", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, pdfBytes);
  assert.ok(doc);
  doc.close();
  assert.doesNotThrow(() => doc.close());
  assert.throws(() => doc.renderPage(0, 100, 100, 0, () => {}), /closed/);
});

test("the WASM module is let go once its last document closes", async () => {
  const m = await loadPdfium(wasmLoader);
  const a = openPdfiumDocument(m, pdfBytes);
  const b = openPdfiumDocument(m, pdfBytes);
  assert.ok(a && b);
  a.close();
  assert.equal(await loadPdfium(wasmLoader), m, "one document still open");
  b.close();
  assert.notEqual(await loadPdfium(wasmLoader), m);
});

test("loading leaves no global accessors behind that would pin the module's heap", async () => {
  const m = await loadPdfium(wasmLoader);
  // The debug build hooks these on globalThis; their getters close over the module.
  for (const k of ["asm", "buffer"]) assert.equal(Object.getOwnPropertyDescriptor(globalThis, k), undefined, k);
  openPdfiumDocument(m, pdfBytes)?.close();
});

const textContent = "BT /F1 12 Tf 10 80 Td (Hello world) Tj 0 -20 Td (Second line) Tj ET";
const textPdf = new TextEncoder().encode(
  `%PDF-1.4\n` +
    `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n` +
    `2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
    `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R` +
    `/Resources<</Font<</F1 5 0 R>>>>>>endobj\n` +
    `4 0 obj<</Length ${textContent.length}>>stream\n${textContent}\nendstream endobj\n` +
    `5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n` +
    `6 0 obj<</Title(My Paper)>>endobj\n` +
    `trailer<</Root 1 0 R/Info 6 0 R/Size 7>>\n%%EOF\n`,
);

test("PDFium reads the page count, each page's text and the title", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, textPdf);
  assert.ok(doc);
  try {
    assert.equal(doc.pageCount(), 1);
    assert.equal(doc.pageText(0), "Hello world\nSecond line");
    assert.equal(doc.title(), "My Paper");
  } finally {
    doc.close();
  }
});

/** A one-page, 200 x 100 pt PDF whose page draws `content` in Helvetica. */
function pdfWithText(content: string): Uint8Array {
  return new TextEncoder().encode(
    `%PDF-1.4\n` +
      `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n` +
      `2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n` +
      `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R` +
      `/Resources<</Font<</F1 5 0 R>>>>>>endobj\n` +
      `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n` +
      `5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n` +
      `trailer<</Root 1 0 R/Size 6>>\n%%EOF\n`,
  );
}

test("PDFium reads a page's text as pdf.js did: one run per line, placed at its baseline", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, textPdf);
  assert.ok(doc);
  try {
    const items = doc.pageTextItems(0);
    assert.deepEqual(items.map((i) => i.str), ["Hello world", "Second line"]);
    assert.deepEqual(items.map((i) => !!i.hasEOL), [true, false]);
    // Joined the way the reader joins them, they read as the page's text.
    assert.equal(items.map((i) => i.str + (i.hasEOL ? "\n" : "")).join(""), doc.pageText(0));
    const [hello, second] = items as [PageTextItem, PageTextItem];
    // Upright 12 pt text from the baseline origin (10, 80).
    const close = (actual: number, expected: number, what: string) => assert.ok(Math.abs(actual - expected) < 0.01, `${what} ${actual}`);
    [12, 0, 0, 12, 10, 80].forEach((v, k) => close(hello.transform[k]!, v, `transform[${k}]`));
    close(hello.height, 12, "height");
    // Helvetica's widths: "Hello world", its space included, is 4.945 em.
    close(hello.width, 59.34, "width");
    close(second.transform[5]!, 60, "second baseline");
    assert.match(hello.fontName ?? "", /Helvetica/);
    assert.equal(hello.fontFamily, "sans-serif");
  } finally {
    doc.close();
  }
  assert.throws(() => doc.pageTextItems(0), /closed/);
});

test("a run's transform carries the text matrix's scale and its rotation", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, pdfWithText("BT /F1 10 Tf 2 0 0 2 20 30 Tm (Big) Tj 0 1 -1 0 150 10 Tm (Up) Tj ET"));
  assert.ok(doc);
  try {
    const items = doc.pageTextItems(0);
    assert.deepEqual(items.map((i) => i.str.trim()).filter(Boolean), ["Big", "Up"]);
    const big = items.find((i) => i.str === "Big")!;
    const up = items.find((i) => i.str === "Up")!;
    assert.ok(Math.abs(big.transform[0]! - 20) < 0.01 && Math.abs(big.height - 20) < 0.01, String(big.transform));
    // Text running up the page: along (0, 10), across (-10, 0).
    [0, 10, -10, 0, 150, 10].forEach((v, k) => assert.ok(Math.abs(up.transform[k]! - v) < 0.01, String(up.transform)));
    assert.ok(up.width > 8 && up.width < 25, `w ${up.width}`);
  } finally {
    doc.close();
  }
});

test("a wide gap on a line becomes a space item, a font change a new run", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, pdfWithText("BT /F1 12 Tf 10 50 Td (Left) Tj 100 0 Td (Right) Tj /F1 8 Tf (Small) Tj ET"));
  assert.ok(doc);
  try {
    const items = doc.pageTextItems(0);
    assert.deepEqual(items.map((i) => i.str), ["Left", " ", "Right", "Small"]);
    const gap = items[1]!;
    assert.equal(gap.height, 0);
    assert.ok(gap.width > 70 && gap.width < 100, `gap ${gap.width}`);
  } finally {
    doc.close();
  }
});

test("a page without text reads as empty and a document without a title has none", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, pdfBytes);
  assert.ok(doc);
  try {
    assert.equal(doc.pageText(0), "");
    assert.deepEqual(doc.pageTextItems(0), []);
    assert.equal(doc.title(), undefined);
    assert.throws(() => doc.pageText(5), /page 6/);
  } finally {
    doc.close();
  }
  assert.throws(() => doc.pageText(0), /closed/);
});

// Two pages. Page 1 holds four links: a web link, a named destination
// (hyperref's `/Dest (cite.a)`), a GoTo action to a name, and an explicit
// destination; plus a `javascript:` URI and a name nothing defines, which are
// dropped. The outline has a chapter with one section.
const linkPdf = new TextEncoder().encode(
  `%PDF-1.4\n` +
    `1 0 obj<</Type/Catalog/Pages 2 0 R/Outlines 20 0 R` +
    `/Names<</Dests 30 0 R>>>>endobj\n` +
    `2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj\n` +
    `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R 6 0 R 7 0 R 8 0 R 9 0 R 13 0 R]>>endobj\n` +
    `4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\n` +
    `5 0 obj<</Type/Annot/Subtype/Link/Rect[10 10 50 20]/A<</S/URI/URI(https://example.com/a)>>>>endobj\n` +
    `6 0 obj<</Type/Annot/Subtype/Link/Rect[60 30 70 20]/Dest(cite.a)>>endobj\n` +
    `7 0 obj<</Type/Annot/Subtype/Link/Rect[80 10 90 20]/A<</S/GoTo/D(cite.b)>>>>endobj\n` +
    `8 0 obj<</Type/Annot/Subtype/Link/Rect[100 10 110 20]/Dest[4 0 R/Fit]>>endobj\n` +
    `9 0 obj<</Type/Annot/Subtype/Link/Rect[120 10 130 20]/A<</S/URI/URI(javascript:alert)>>>>endobj\n` +
    `13 0 obj<</Type/Annot/Subtype/Link/Rect[140 10 150 20]/Dest(nowhere)>>endobj\n` +
    `10 0 obj[4 0 R/XYZ 20 70 0]endobj\n` +
    `20 0 obj<</Type/Outlines/First 21 0 R/Last 21 0 R/Count 2>>endobj\n` +
    `21 0 obj<</Title(Chapter)/Parent 20 0 R/Dest[3 0 R/Fit]/First 22 0 R/Last 22 0 R/Count 1>>endobj\n` +
    `22 0 obj<</Title(  )/Parent 21 0 R/A<</S/GoTo/D(cite.a)>>>>endobj\n` +
    `30 0 obj<</Names[(cite.a) 10 0 R (cite.b)[4 0 R/XYZ 5 6 0]]>>endobj\n` +
    `trailer<</Root 1 0 R/Size 31>>\n%%EOF\n`,
);

test("PDFium reads a page's links: web, named, GoTo and explicit destinations", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, linkPdf);
  assert.ok(doc);
  try {
    assert.deepEqual(doc.pageLinks(0), [
      { rect: [10, 10, 50, 20], url: "https://example.com/a" },
      { rect: [60, 20, 70, 30], dest: { page: 2, x: 20, y: 70 }, destName: "cite.a" },
      { rect: [80, 10, 90, 20], dest: { page: 2, x: 5, y: 6 }, destName: "cite.b" },
      { rect: [100, 10, 110, 20], dest: { page: 2 } },
    ]);
    assert.deepEqual(doc.pageLinks(1), []);
    assert.throws(() => doc.pageLinks(2), /page 3/);
  } finally {
    doc.close();
  }
  assert.throws(() => doc.pageLinks(0), /closed/);
});

test("PDFium reads the outline; a blank title reads as Untitled", async () => {
  const m = await loadPdfium(wasmLoader);
  const doc = openPdfiumDocument(m, linkPdf);
  assert.ok(doc);
  try {
    assert.deepEqual(doc.outline(), [
      { title: "Chapter", pageNumber: 1, items: [{ title: "Untitled", pageNumber: 2 }] },
    ]);
  } finally {
    doc.close();
  }
  const plain = openPdfiumDocument(m, pdfBytes);
  assert.ok(plain);
  try {
    assert.deepEqual(plain.outline(), []);
    assert.deepEqual(plain.pageLinks(0), []);
  } finally {
    plain.close();
  }
});

test("PDFium reads a page's box (crop box within the media box) and its /Rotate", async () => {
  const m = await loadPdfium(wasmLoader);
  const boxed = new TextEncoder().encode(
    `%PDF-1.4
` +
      `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
` +
      `2 0 obj<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>endobj
` +
      `3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/CropBox[10 20 300 70]/Rotate 90>>endobj
` +
      `4 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj
` +
      `trailer<</Root 1 0 R/Size 5>>
%%EOF
`,
  );
  const doc = openPdfiumDocument(m, boxed);
  assert.ok(doc);
  try {
    assert.deepEqual(doc.pageBox(0), { view: [10, 20, 200, 70], rotate: 90 });
    assert.deepEqual(doc.pageBox(1), { view: [0, 0, 612, 792], rotate: 0 });
  } finally {
    doc.close();
  }
});

test("renderPage and pageText handle null bitmap/textPage allocations without leaking page", async () => {
  const m = await loadPdfium(wasmLoader);
  const closedPages: number[] = [];
  const destroyedBitmaps: number[] = [];
  const wrapped = Object.create(m, {
    FPDFBitmap_Create: { value: () => 0 },
    FPDFBitmap_Destroy: {
      value: (bm: number) => {
        destroyedBitmaps.push(bm);
        return m.FPDFBitmap_Destroy(bm);
      },
    },
    FPDFText_LoadPage: { value: () => 0 },
    FPDF_ClosePage: {
      value: (page: number) => {
        closedPages.push(page);
        return m.FPDF_ClosePage(page);
      },
    },
  }) as typeof m;
  const doc = openPdfiumDocument(wrapped, pdfBytes);
  assert.ok(doc);
  try {
    assert.throws(() => doc.renderPage(0, 100, 100, 0, () => {}), /failed to allocate/);
    assert.equal(destroyedBitmaps.length, 0);
    assert.equal(closedPages.length, 1);
    assert.equal(doc.pageText(0), "");
    assert.equal(closedPages.length, 2);
  } finally {
    doc.close();
  }
});

test("retainPdfium keeps one WASM module alive across sequential docs and destroys it on release", async () => {
  const release = retainPdfium();
  let firstModule: Awaited<ReturnType<typeof loadPdfium>>;
  try {
    firstModule = await loadPdfium(wasmLoader);
    const a = openPdfiumDocument(firstModule, pdfBytes);
    assert.ok(a);
    a.close();
    assert.equal(await loadPdfium(wasmLoader), firstModule, "batch hold retains module after close");
    const b = openPdfiumDocument(firstModule, pdfBytes);
    assert.ok(b);
    b.close();
    assert.equal(await loadPdfium(wasmLoader), firstModule, "second doc still reuses same module");
  } finally {
    release();
  }
  const afterRelease = await loadPdfium(wasmLoader);
  assert.notEqual(afterRelease, firstModule, "releasing final hold tears down module");
  openPdfiumDocument(afterRelease, pdfBytes)?.close();
});

// Must remain last: loads a fake PDFium stub into the module cache without closing a doc.
test("only accessors the init added are removed; other globals stay", async () => {
  const g = globalThis as Record<string, unknown>;
  g.wfKeptValue = 1;
  Object.defineProperty(globalThis, "wfKeptGetter", { configurable: true, get: () => 2 });
  const fakeLib = async () =>
    ({
      init: async () => {
        Object.defineProperty(globalThis, "wfDebugHook", { configurable: true, get: () => undefined });
        g.wfAddedValue = 3;
        return { PDFiumExt_Init() {} };
      },
    }) as unknown as typeof import("@embedpdf/pdfium");
  const m = await loadPdfium(wasmLoader, fakeLib);
  try {
    assert.equal(Object.getOwnPropertyDescriptor(globalThis, "wfDebugHook"), undefined);
    assert.equal(g.wfKeptValue, 1);
    assert.equal(g.wfKeptGetter, 2);
    assert.equal(g.wfAddedValue, 3);
  } finally {
    for (const k of ["wfKeptValue", "wfKeptGetter", "wfAddedValue"]) delete g[k];
  }
  assert.ok(m);
});
