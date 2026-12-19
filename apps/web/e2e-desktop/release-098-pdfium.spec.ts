/** 0.9.8: PDFium paints the reader as pdf.js does (zoom, scroll, text layer) without falling back. */
import { expect, openInProject, openRoute, recordFetches, test } from "./dev-app";
import type { Page } from "@playwright/test";

const PAPER = "ai-stuff/papers/barlow-twins-self-supervised-learning-via-redundancy-reduction--5efc3f.paper.md";

/** Ink share and a 16x16 grey thumbnail of a page's bitmap; ink = pixels darker than 200. */
function look(app: Page, index: number) {
  return app.evaluate((i) => {
    // The page is an <img> (pdf-reader.tsx): copy it into a scratch canvas to read its pixels.
    const img = document.querySelectorAll<HTMLElement>(".pdf-reader-page-row")[i]?.querySelector<HTMLImageElement>("img.pdf-reader-bitmap[src]");
    if (!img || !img.complete || !img.naturalWidth) return null;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let ink = 0;
    const thumb = new Array(256).fill(0);
    const count = new Array(256).fill(0);
    for (let y = 0; y < canvas.height; y += 2) {
      for (let x = 0; x < canvas.width; x += 2) {
        const o = (y * canvas.width + x) * 4;
        const grey = (data[o] + data[o + 1] + data[o + 2]) / 3;
        if (grey < 200) ink++;
        const cell = Math.floor((y / canvas.height) * 16) * 16 + Math.floor((x / canvas.width) * 16);
        thumb[cell] += grey;
        count[cell]++;
      }
    }
    return { width: canvas.width, ink: ink / ((canvas.width * canvas.height) / 4), thumb: thumb.map((t, k) => t / Math.max(1, count[k])) };
  }, index);
}

test.describe.configure({ mode: "serial" });

test.describe("0.9.8 PDFium reader", () => {
  const firstPage: Record<string, number[]> = {};

  for (const engine of ["pdfjs", "pdfium"] as const) {
    test(`${engine} paints, zooms, scrolls to the last page and keeps the text layer`, async ({ app }) => {
      const warnings: string[] = [];
      app.on("console", (m) => { if (m.text().includes("[pdfium]")) warnings.push(m.text()); });
      await openInProject(app, "/papers");
      await app.evaluate((e) => localStorage.setItem("wf:pdfEngine", e), engine);
      const fetched = await recordFetches(app);
      try {
        // page=1: else the reader reopens where the last run left it, the last page, and page 1 never paints.
        await openRoute(app, "/reader?paper=" + encodeURIComponent(PAPER) + "&page=1");
        const rows = app.locator(".pdf-reader-page-row");
        await expect(rows.first().locator("img.pdf-reader-bitmap[src]").first()).toBeVisible({ timeout: 60_000 });
        await expect.poll(async () => (await look(app, 0))?.ink ?? 0, { timeout: 20_000 }).toBeGreaterThan(0.005);
        if (engine === "pdfium") {
          expect(await fetched("/pdfium.wasm"), "PDFium never loaded").toBe(true);
        }
        // Some ink shows before the page has finished painting (a cold start paints in passes): wait until it holds still.
        let prev = "";
        await expect
          .poll(async () => {
            const thumb = (await look(app, 0))!.thumb.map(Math.round).join();
            const still = thumb === prev;
            prev = thumb;
            return still;
          }, { timeout: 20_000, intervals: [300] })
          .toBe(true);
        firstPage[engine] = (await look(app, 0))!.thumb;

        // The text layer comes from pdf.js under both engines: selection and search need it.
        await expect.poll(() => rows.first().locator(".pdf-reader-textlayer span").count(), { timeout: 20_000 }).toBeGreaterThan(20);

        // Zoom in: the bitmap repaints wider and still holds the page.
        const width = (await look(app, 0))!.width;
        await rows.first().click({ position: { x: 5, y: 5 } });
        await app.keyboard.press("Control+=");
        await app.keyboard.press("Control+=");
        await expect.poll(async () => (await look(app, 0))?.width ?? 0, { timeout: 20_000 }).toBeGreaterThan(width * 1.15);
        await expect.poll(async () => (await look(app, 0))?.ink ?? 0, { timeout: 20_000 }).toBeGreaterThan(0.005);
        await app.keyboard.press("Control+0");

        // Scroll to the last page: it paints too.
        const last = (await rows.count()) - 1;
        expect(last).toBeGreaterThan(3);
        await rows.nth(last).scrollIntoViewIfNeeded();
        await expect.poll(async () => (await look(app, last))?.ink ?? 0, { timeout: 30_000 }).toBeGreaterThan(0.001);

        const cdp = await app.context().newCDPSession(app);
        await cdp.send("HeapProfiler.collectGarbage");
        await cdp.send("Performance.enable");
        const { metrics } = await cdp.send("Performance.getMetrics");
        await cdp.detach();
        const heap = metrics.find((m: { name: string }) => m.name === "JSHeapUsedSize")?.value ?? 0;
        console.log(`${engine}: ${last + 1} pages, JS heap ${Math.round(heap / 2 ** 20)} MB`);
        expect(warnings, "PDFium fell back to pdf.js").toEqual([]);
      } finally {
        await app.evaluate(() => localStorage.removeItem("wf:pdfEngine"));
      }
    });
  }

  test("with no wf:pdfEngine set, desktop paints with PDFium", async ({ app }) => {
    await openInProject(app, "/papers");
    await app.evaluate(() => localStorage.removeItem("wf:pdfEngine"));
    const fetched = await recordFetches(app);
    // page=1: else the reader reopens where the last run left it, and page 1 never paints.
    await openRoute(app, "/reader?paper=" + encodeURIComponent(PAPER) + "&page=1");
    await expect(app.locator(".pdf-reader-page-row").first().locator("img.pdf-reader-bitmap[src]").first()).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => fetched("/pdfium.wasm"), { timeout: 20_000 })
      .toBe(true);
  });

  test("PDFium's first page matches pdf.js's", () => {
    const a = firstPage.pdfjs;
    const b = firstPage.pdfium;
    expect(a && b, "both engines ran").toBeTruthy();
    const diff = a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
    console.log(`mean grey difference per cell: ${diff.toFixed(2)}`);
    expect(diff).toBeLessThan(6);
  });
});
