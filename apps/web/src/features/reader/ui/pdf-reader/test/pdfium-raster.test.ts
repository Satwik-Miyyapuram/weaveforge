/**
 * PDFium raster behind `wf:pdfEngine`: flag parsing, rotation mapping, lazy WASM
 * load with retry, and real rendering of a tiny generated PDF.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import {
  loadPdfium,
  openPdfiumDocument,
  pdfiumRotate,
  readPdfEngine,
} from "../pdfium-raster";

const wasmLoader = async () => {
  const b = readFileSync(createRequire(import.meta.url).resolve("@embedpdf/pdfium/pdfium.wasm"));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

test("readPdfEngine: PDFium on desktop, pdf.js on the web, the stored flag wins", () => {
  const denied = {
    getItem: () => {
      throw new Error("denied");
    },
  };
  for (const [desktop, fallback] of [[true, "pdfium"], [false, "pdfjs"]] as const) {
    assert.equal(readPdfEngine(undefined, desktop), fallback);
    assert.equal(readPdfEngine({ getItem: () => null }, desktop), fallback);
    assert.equal(readPdfEngine(denied, desktop), fallback);
    for (const v of ["PDFium", ""]) {
      assert.equal(readPdfEngine({ getItem: () => v }, desktop), fallback, v);
    }
    assert.equal(readPdfEngine({ getItem: () => "pdfium" }, desktop), "pdfium");
    assert.equal(readPdfEngine({ getItem: () => "pdfjs" }, desktop), "pdfjs");
  }
});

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
