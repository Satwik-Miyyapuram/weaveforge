/**
 * 0.9.8 pen ink with a simulated pen (real-pen test plan, tier 1): Chromium's `Input.dispatchMouseEvent` with
 * `pointerType: "pen"` reaches the app as a pen PointerEvent with pressure and tilt. Every case is checked on
 * screen, pixel by pixel against the sheet before the stroke: hover, wet ink while the nib is down, a tap dot,
 * pressure width, a fast long stroke with no gaps, a loop that stays open, a sharp cusp, a lift and re-tap within
 * 50 ms as two strokes (by undo), the barrel button, the saved file, and the same pen on a PDF page with pdf.js and
 * with PDFium (`wf:pdfEngine`).
 *
 * Selectors: Ink mode and `Pen (P)` as in ink.spec.ts; the PDF page `.pdf-reader-page-row` and its ink sheet
 * `.pdf-reader-ink-pen` (features/reader/ui/pdf-reader/pdf-reader.tsx:1839, pdf-ink-pen.tsx:194); the barrel routes
 * to the lasso (crates/wf-ink/src/gesture.rs:220); the PDFium fallback warning (use-pdf-rendering.ts:510).
 */
import type { CDPSession, Locator, Page } from "@playwright/test";
import { deleteOpenNote, expect, findNoteFile, nameNewNote, openInProject, openProject, openRoute, recordFetches, test } from "./dev-app";

type Box = { x: number; y: number; width: number; height: number };
type Pen = { force?: number; tiltX?: number; buttons?: number };

const NAME = `e2e-pen-${Date.now()}`;
// A paper in the Dev vault (a copy, never the user's thesis vault); its ink is undone and its new files trashed.
const PAPER = "ai-stuff/papers/barlow-twins-self-supervised-learning-via-redundancy-reduction--5efc3f.paper.md";
// A pixel counts as ink when its colour moved this far (sum of RGB deltas) from the sheet before the stroke.
const INK_DELTA = 60;

/** One pen event over CDP. `buttons` 0 is a hovering pen, 1 the nib down, 2 the barrel held. */
async function pen(cdp: CDPSession, type: "mousePressed" | "mouseMoved" | "mouseReleased", x: number, y: number, o: Pen = {}) {
  const buttons = o.buttons ?? (type === "mouseMoved" ? 0 : 1);
  const button = type === "mouseMoved" ? "none" : buttons & 2 ? "right" : "left";
  await cdp.send("Input.dispatchMouseEvent", {
    type, x, y, button, buttons: type === "mouseReleased" ? 0 : buttons, clickCount: type === "mouseMoved" ? 0 : 1,
    pointerType: "pen", force: type === "mouseReleased" ? 0 : o.force ?? 0.5, tiltX: o.tiltX ?? 0, tiltY: 0,
  } as never);
}

/** A stroke through `points`: nib down on the first, moves, up on the last. */
async function stroke(cdp: CDPSession, points: [number, number][], o: Pen = {}) {
  const [first, ...rest] = points;
  await pen(cdp, "mousePressed", first![0], first![1], o);
  for (const [x, y] of rest) await pen(cdp, "mouseMoved", x, y, { ...o, buttons: o.buttons ?? 1 });
  const last = points[points.length - 1]!;
  await pen(cdp, "mouseReleased", last[0], last[1], o);
}

/** `n` points on the line from a to b, ends included. */
function line(a: [number, number], b: [number, number], n: number): [number, number][] {
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
}

/** Pixels that changed between two screenshots of the same clip, and the clip's per-column ink. */
function inkDiff(app: Page, before: Buffer, after: Buffer): Promise<{ pixels: number; columns: boolean[]; at: (x: number, y: number, r: number) => number }> {
  return app
    .evaluate(
      async ([a, b, delta]) => {
        const decode = async (b64: string) => {
          const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const ctx = canvas.getContext("2d")!;
          ctx.drawImage(bitmap, 0, 0);
          return { w: bitmap.width, h: bitmap.height, d: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
        };
        const [x, y] = [await decode(a), await decode(b)];
        const mask: number[] = [];
        for (let i = 0; i < x.d.length; i += 4) {
          const moved = Math.abs(x.d[i]! - y.d[i]!) + Math.abs(x.d[i + 1]! - y.d[i + 1]!) + Math.abs(x.d[i + 2]! - y.d[i + 2]!);
          mask.push(moved > delta ? 1 : 0);
        }
        return { w: x.w, h: x.h, mask };
      },
      [before.toString("base64"), after.toString("base64"), INK_DELTA] as const,
    )
    .then(({ w, h, mask }) => {
      // Screenshots are in device pixels; callers scale CSS offsets by `scale`.
      const columns = Array.from({ length: w }, (_, c) => mask.some((v, i) => v === 1 && i % w === c));
      const at = (px: number, py: number, r: number) => {
        let n = 0;
        for (let yy = Math.max(0, py - r); yy <= Math.min(h - 1, py + r); yy++)
          for (let xx = Math.max(0, px - r); xx <= Math.min(w - 1, px + r); xx++) n += mask[yy * w + xx]!;
        return n;
      };
      return { pixels: mask.reduce((s, v) => s + v, 0), columns, at };
    });
}

/** Screenshot of `box` in CSS pixels; `scale` maps CSS offsets in it to screenshot pixels. */
async function shot(app: Page, box: Box) {
  return app.screenshot({ clip: box, animations: "disabled" });
}

/** Pen events the app saw, recorded on the document in the capture phase. */
async function recordPointers(app: Page) {
  await app.evaluate(() => {
    const w = window as any;
    w.__penSeen = [];
    if (w.__penRec) return;
    w.__penRec = true;
    for (const type of ["pointerdown", "pointermove", "pointerup"])
      document.addEventListener(type, (e) => {
        const p = e as PointerEvent;
        w.__penSeen.push({ type, pointerType: p.pointerType, pressure: p.pressure, buttons: p.buttons, tiltX: p.tiltX });
      }, true);
  });
}
const seen = (app: Page) =>
  app.evaluate(() => (window as any).__penSeen as { type: string; pointerType: string; pressure: number; buttons: number; tiltX: number }[]);

/** A band at fraction `fy` of the sheet's on-screen part: where one case draws, apart from the others. */
async function band(sheet: Locator, fy: number, h = 70): Promise<Box> {
  const b = (await sheet.boundingBox())!;
  const bottom = Math.min(b.y + b.height, await sheet.page().evaluate(() => innerHeight));
  const top = Math.max(b.y, 0);
  const y = Math.round(Math.min(top + (bottom - top) * fy, bottom - h));
  const left = Math.max(b.x, 0);
  return { x: Math.round(left + 20), y, width: Math.round(Math.min(b.x + b.width - left - 40, 520)), height: h };
}

/** CSS-pixel scale of screenshots (device pixel ratio). */
const dpr = (app: Page) => app.evaluate(() => window.devicePixelRatio || 1);

/**
 * Five 6 px screen loops written fast, then checked: no gaps, ink within 2 px of every path point, every loop
 * open. The sizes are screen px, so at any zoom the same hand on screen must give the same loops.
 */
async function smallCursive(app: Page, cdp: CDPSession, b: Box, scale: number) {
  // Five 6 px loops like `lllll` (curve-smoothness.test.ts's `cursive`),
  // twenty samples a loop, 4 ms apart with no await per sample: 80 ms a loop, about 150 mm/s, fast handwriting.
  const [x0, y0, r] = [b.x + 150, b.y + 35, 6];
  const path = (t: number): [number, number] => [x0 + 0.4 * r * t + r * Math.sin(t), y0 + 1.6 * r * Math.cos(t)];
  const end = 10 * Math.PI;
  const points = Array.from({ length: 101 }, (_, i) => path((i / 100) * end));
  const before = await shot(app, b);
  const t0 = Date.now() / 1000;
  const send = (type: "mousePressed" | "mouseMoved" | "mouseReleased", [x, y]: [number, number], i: number) =>
    cdp.send("Input.dispatchMouseEvent", {
      type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mouseReleased" ? 0 : 1,
      clickCount: type === "mouseMoved" ? 0 : 1, pointerType: "pen", force: type === "mouseReleased" ? 0 : 0.5,
      tiltX: 0, tiltY: 0, timestamp: t0 + i * 0.004,
    } as never);
  await Promise.all([
    send("mousePressed", points[0]!, 0),
    ...points.slice(1).map((p, i) => send("mouseMoved", p, i + 1)),
    send("mouseReleased", points[points.length - 1]!, points.length),
  ]);
  // The settled stroke replaces the wet one; at a high zoom that paint can take longer, so wait for it to show.
  const t = Date.now();
  let d = await inkDiff(app, before, await shot(app, b));
  while (d.pixels === 0 && Date.now() - t < 5000) {
    await app.waitForTimeout(200);
    d = await inkDiff(app, before, await shot(app, b));
  }
  await app.waitForTimeout(400);
  d = await inkDiff(app, before, await shot(app, b));
  const s = (v: number) => Math.round(v * scale);
  // The settled end is the filtered end, not the lift point (pointerUp), so it may stop up to 5 px short as
  // the straight-line lift test allows. The path starts at x0; the loops between its ends only turn back.
  const lift = path(end);
  const [left, right] = [x0 - b.x + 1, lift[0] - b.x - 5];
  const run = d.columns.slice(s(left), s(right));
  expect(run.filter(Boolean).length / run.length, "gaps in the cursive").toBeGreaterThan(0.97);
  // Every point of the true path, 40 a loop, has ink within 2 px, up to 5 px before the lift.
  const off = Array.from({ length: 201 }, (_, i) => path((i / 200) * end))
    .filter(([x, y]) => Math.hypot(x - lift[0], y - lift[1]) > 5)
    .filter(([x, y]) => d.at(s(x - b.x), s(y - b.y), s(2)) === 0)
    .map(([x, y]) => [Math.round(x - b.x), Math.round(y - b.y)]);
  expect(off, "path points with no ink near them").toEqual([]);
  // Each loop is open: inside a box from above its top (t = pi, y0 - 9.6) to below the crossing (t = pi +- 2.13,
  // y0 + 5.1) and above the joins (y0 + 9.6), some paper pixel has ink left, right, above and below it. Below the
  // crossing the strands part into an X that is open at the bottom, so only a hole passes. The loop narrows to a
  // pixel or two near its top and where the hole sits depends on how the stroke lands on the pixel grid, so the
  // hole may be anywhere in the box.
  const shut = [0, 1, 2, 3, 4]
    .map((k) => path(Math.PI + 2 * Math.PI * k)[0])
    .filter((x) => {
      const [x1, x2, y1, y2] = [s(x - 5 - b.x), s(x + 5 - b.x), s(y0 - 11 - b.y), s(y0 + 7 - b.y)];
      const ink = (px: number, py: number) => d.at(px, py, 0) > 0;
      const walls = (px: number, py: number, dx: number, dy: number) => {
        for (let qx = px + dx, qy = py + dy; qx >= x1 && qx <= x2 && qy >= y1 && qy <= y2; qx += dx, qy += dy)
          if (ink(qx, qy)) return true;
        return false;
      };
      for (let py = y1; py <= y2; py++)
        for (let px = x1; px <= x2; px++)
          if (!ink(px, py) && walls(px, py, -1, 0) && walls(px, py, 1, 0) && walls(px, py, 0, -1) && walls(px, py, 0, 1))
            return false;
      return true;
    })
    .map((x) => Math.round(x - b.x));
  expect(shut, "loops filled in or collapsed").toEqual([]);
}

test.describe.serial("0.9.8 simulated pen", () => {
  let cdp: CDPSession;
  let sheet: Locator;
  let scale = 1;

  test.beforeAll(async ({ dev }) => {
    const app = dev.contexts()[0]!.pages().find((p) => p.url().startsWith("https://app.localhost"))!;
    cdp = await app.context().newCDPSession(app);
  });

  test("a note opens in Ink with the pen, and the app sees a pen with pressure and tilt", async ({ app }) => {
    await openInProject(app, "/notes");
    await app.getByRole("button", { name: "New note" }).first().click();
    await nameNewNote(app, NAME);
    await app.getByRole("button", { name: "Ink", exact: true }).click();
    await app.getByRole("button", { name: "Pen (P)" }).first().click();
    sheet = app.locator(".ink-canvas").first();
    await expect(sheet).toBeVisible({ timeout: 20_000 });
    await expect(sheet).not.toHaveAttribute("aria-busy", "true", { timeout: 10_000 });
    // Opening Ink scrolls the sheet into view smoothly; a stroke drawn mid-scroll bends as the sheet moves under the pen.
    let last = "";
    await expect.poll(async () => { const now = JSON.stringify(await sheet.boundingBox()); const still = now === last; last = now; return still; }, { intervals: [200] }).toBe(true);
    scale = await dpr(app);
    await recordPointers(app);

    const b = await band(sheet, 0.05);
    await stroke(cdp, line([b.x + 20, b.y + 35], [b.x + 120, b.y + 35], 10), { force: 0.7, tiltX: 30 });
    const events = await seen(app);
    const down = events.find((e) => e.type === "pointerdown")!;
    expect(down, "no pointerdown reached the page").toBeTruthy();
    expect(down.pointerType).toBe("pen");
    expect(down.pressure).toBeCloseTo(0.7, 1);
    expect(down.tiltX).toBe(30);
  });

  test("a hovering pen leaves no ink", async ({ app }) => {
    const b = await band(sheet, 0.17);
    const before = await shot(app, b);
    for (const [x, y] of line([b.x + 20, b.y + 35], [b.x + 400, b.y + 35], 30)) await pen(cdp, "mouseMoved", x, y);
    const after = await shot(app, b);
    expect((await inkDiff(app, before, after)).pixels).toBe(0);
  });

  test("wet ink shows while the nib is still down, and the settled line reaches the lift point", async ({ app }) => {
    const b = await band(sheet, 0.29);
    const before = await shot(app, b);
    const points = line([b.x + 20, b.y + 35], [b.x + 300, b.y + 35], 30);
    await pen(cdp, "mousePressed", points[0]![0], points[0]![1]);
    for (const [x, y] of points.slice(1)) await pen(cdp, "mouseMoved", x, y, { buttons: 1 });
    await app.waitForTimeout(100);
    const s = (v: number) => Math.round(v * scale);
    const wet = await inkDiff(app, before, await shot(app, b));
    await pen(cdp, "mouseReleased", points[30]![0], points[30]![1]);
    await app.waitForTimeout(300);
    const dry = await inkDiff(app, before, await shot(app, b));
    // The wet line may run past the nib: Chromium's predicted samples ride its tail until the next real sample,
    // and CDP sends none while the pen holds still. They never commit, so the settled line ends at the lift.
    const end = (m: boolean[]) => (m.lastIndexOf(true) + 1) / scale - 20;
    test.info().annotations.push({ type: "wet-vs-dry-end-css", description: JSON.stringify({ wet: end(wet.columns), dry: end(dry.columns) }) });
    const covered = (m: boolean[]) => m.slice(s(25), s(295)).filter(Boolean).length / (s(295) - s(25));
    expect(covered(wet.columns), "no wet ink along the path while the nib was down").toBeGreaterThan(0.97);
    expect(covered(dry.columns), "the settled line has gaps or stops short").toBeGreaterThan(0.97);
    expect(end(dry.columns), "the settled line stops short of the lift").toBeGreaterThan(275);
    expect(end(dry.columns), "the settled line runs past the lift").toBeLessThan(290);
  });

  test("a tap leaves a dot", async ({ app }) => {
    const b = await band(sheet, 0.41);
    const before = await shot(app, b);
    await stroke(cdp, [[b.x + 50, b.y + 35]]);
    await app.waitForTimeout(300);
    const d = await inkDiff(app, before, await shot(app, b));
    expect(d.at(Math.round(50 * scale), Math.round(35 * scale), Math.round(4 * scale)), "no dot under the tap").toBeGreaterThan(0);
  });

  test("small fast cursive keeps every loop and follows the pen", async ({ app }) => {
    // Right of the tap dot in the same band.
    await smallCursive(app, cdp, await band(sheet, 0.41), scale);
  });

  test("pressing harder draws a wider line", async ({ app }) => {
    const b = await band(sheet, 0.53, 90);
    const before = await shot(app, b);
    await stroke(cdp, line([b.x + 20, b.y + 25], [b.x + 320, b.y + 25], 30), { force: 0.1 });
    await app.waitForTimeout(300);
    const light = (await inkDiff(app, before, await shot(app, b))).pixels;
    await stroke(cdp, line([b.x + 20, b.y + 65], [b.x + 320, b.y + 65], 30), { force: 1 });
    await app.waitForTimeout(300);
    const heavy = (await inkDiff(app, before, await shot(app, b))).pixels - light;
    test.info().annotations.push({ type: "pressure", description: JSON.stringify({ light, heavy }) });
    expect(light).toBeGreaterThan(0);
    expect(heavy).toBeGreaterThan(light * 1.3);
  });

  test("a fast long stroke in three moves has no gaps, a loop stays open, a cusp stays sharp", async ({ app }) => {
    const b = await band(sheet, 0.66, 110);
    const before = await shot(app, b);
    // Fast: 300 px in three samples.
    await stroke(cdp, [[b.x + 20, b.y + 15], [b.x + 120, b.y + 15], [b.x + 220, b.y + 15], [b.x + 320, b.y + 15]]);
    // Loop: a 30 px circle, quick.
    const loop: [number, number][] = Array.from({ length: 25 }, (_, i) => [b.x + 400 + 30 * Math.cos((i / 24) * 2 * Math.PI), b.y + 60 + 30 * Math.sin((i / 24) * 2 * Math.PI)]);
    await stroke(cdp, loop);
    // Cusp: down 60 px and straight back up; the turn is at (b.x + 60, b.y + 100).
    await stroke(cdp, [...line([b.x + 40, b.y + 40], [b.x + 60, b.y + 100], 8), ...line([b.x + 60, b.y + 100], [b.x + 80, b.y + 40], 8).slice(1)]);
    await app.waitForTimeout(400);
    const img = await shot(app, b);
    const d = await inkDiff(app, before, img);
    const s = (v: number) => Math.round(v * scale);
    const run = d.columns.slice(s(25), s(315));
    expect(run.filter(Boolean).length / run.length, "gaps in the fast stroke").toBeGreaterThan(0.97);
    expect(d.at(s(400), s(60), s(6)), "the loop's middle filled in").toBe(0);
    expect(d.at(s(400 + 30), s(60), s(4)), "no ink on the loop's ring").toBeGreaterThan(0);
    expect(d.at(s(60), s(97), s(4)), "the cusp's tip was rounded off").toBeGreaterThan(0);
  });

  test("a lift and re-tap within 50 ms makes two strokes: one undo takes only the second", async ({ app }) => {
    const b = await band(sheet, 0.8);
    const before = await shot(app, b);
    const t = Date.now();
    await stroke(cdp, line([b.x + 20, b.y + 35], [b.x + 120, b.y + 35], 4));
    await stroke(cdp, line([b.x + 220, b.y + 35], [b.x + 320, b.y + 35], 4));
    test.info().annotations.push({ type: "retap-ms", description: String(Date.now() - t) });
    await app.waitForTimeout(300);
    const s = (v: number) => Math.round(v * scale);
    const both = await inkDiff(app, before, await shot(app, b));
    expect(both.at(s(50), s(35), s(4))).toBeGreaterThan(0);
    expect(both.at(s(250), s(35), s(4))).toBeGreaterThan(0);
    await app.getByRole("button", { name: "Undo", exact: true }).first().click();
    await app.waitForTimeout(300);
    const one = await inkDiff(app, before, await shot(app, b));
    expect(one.at(s(50), s(35), s(4)), "undo took the first stroke too: the two were one").toBeGreaterThan(0);
    expect(one.at(s(250), s(35), s(4))).toBe(0);
    await app.getByRole("button", { name: "Redo", exact: true }).first().click();
    await app.waitForTimeout(300);
    expect((await inkDiff(app, before, await shot(app, b))).at(s(250), s(35), s(4))).toBeGreaterThan(0);
  });

  test("the barrel button held draws no ink (it lassos)", async ({ app }) => {
    const b = await band(sheet, 0.9, 60);
    const before = await shot(app, b);
    await stroke(cdp, line([b.x + 340, b.y + 30], [b.x + 500, b.y + 30], 20), { buttons: 2 });
    await app.waitForTimeout(300);
    await app.keyboard.press("Escape");
    const s = (v: number) => Math.round(v * scale);
    expect((await inkDiff(app, before, await shot(app, b))).at(s(420), s(30), s(3))).toBe(0);
  });

  test("the pen's strokes are saved beside the note", async ({ app }) => {
    const note = await findNoteFile(app, NAME);
    expect(note).toBeTruthy();
    const ink = note!.replace(/\.md$/, ".ink");
    await expect
      .poll(async () => {
        const files = (await app.evaluate((d) => (window as any).weaveforge.listVaultFiles(d), ink)) as { path: string }[] | null;
        return (files ?? []).filter((f) => f.path.endsWith(".inkb")).length;
      }, { timeout: 10_000 })
      .toBeGreaterThan(0);
    await deleteOpenNote(app, NAME);
  });

  test("small fast cursive zoomed in to 400 % keeps every loop, as at 100 %", async ({ app }) => {
    // The same 6 px screen loops on a fresh note at 400 %: about 1.6 mm on the page. Each cleanup distance is a
    // screen distance, so the loops must survive as they do at 100 %, not be smoothed shut.
    const zoomed = `${NAME}-zoom`;
    await app.getByRole("button", { name: "New note" }).first().click();
    await nameNewNote(app, zoomed);
    await app.getByRole("button", { name: "Ink", exact: true }).click();
    await app.getByRole("button", { name: "Pen (P)" }).first().click();
    sheet = app.locator(".ink-canvas").first();
    await expect(sheet).toBeVisible({ timeout: 20_000 });
    scale = await dpr(app);
    // A narrow bar folds the zoom pill into More, so press its buttons wherever they are. The canvas stays the
    // pane's size; the page under it grows with the zoom, so measure the page.
    const page = app.locator(".ink-page-live").first();
    const width = async () => (await page.boundingBox())!.width;
    const zoomButton = async (name: "Zoom in" | "Zoom out") => {
      const pill = app.locator(".ink-zoom-pill:visible").first();
      if (!(await pill.count())) await app.getByRole("button", { name: "More ink options" }).first().click();
      return pill.getByRole("button", { name, exact: true });
    };
    // The zoom is the paper's, so the nib grows with it: the default nib at 400 % is wider than these loops on
    // screen. The finest nib at 400 % is about the default's width at 100 %; put the old one back after, as the
    // width is kept per colour in the workspace's settings.
    const nibButton = async (name: string | RegExp) => {
      const group = app.getByRole("group", { name: "Pen nib width" }).locator("visible=true").first();
      if (!(await group.count())) await app.getByRole("button", { name: "Pen colour and nib" }).first().click();
      return group.getByRole("button", { name, exact: typeof name === "string" });
    };
    const oldNib = await (await nibButton(/^Nib [\d.]+ mm$/)).and(app.locator("[aria-pressed=true]")).first().getAttribute("aria-label");
    await (await nibButton("Nib 0.1 mm")).click();
    await app.keyboard.press("Escape");
    const fit = await width();
    let ins = 0;
    try {
      for (; ins < 12 && (await width()) < fit * 3.9; ins++) {
        const was = await width();
        await (await zoomButton("Zoom in")).click();
        await expect.poll(width).toBeGreaterThan(was);
      }
      expect(await width()).toBeGreaterThan(fit * 3.9);
      await app.keyboard.press("Escape");
      let last = "";
      await expect.poll(async () => { const now = JSON.stringify(await sheet.boundingBox()); const still = now === last; last = now; return still; }, { intervals: [300] }).toBe(true);
      await smallCursive(app, cdp, await band(sheet, 0.3), scale);
      await smallCursive(app, cdp, await band(sheet, 0.7), scale);
    } finally {
      for (; ins > 0; ins--) await (await zoomButton("Zoom out")).click();
      await app.keyboard.press("Escape");
      if (oldNib) await (await nibButton(oldNib)).click();
      await app.keyboard.press("Escape");
      await deleteOpenNote(app, zoomed);
    }
  });

  for (const engine of ["pdfjs", "pdfium"] as const) {
    test(`the pen inks a PDF page with ${engine}, and undo takes it back`, async ({ app }) => {
      const warnings: string[] = [];
      app.on("console", (m) => { if (m.text().includes("[pdfium]")) warnings.push(m.text()); });
      const dir = PAPER.slice(0, PAPER.lastIndexOf("/"));
      const list = async () => ((await app.evaluate((d) => (window as any).weaveforge.listVaultFiles(d), dir)) as { path: string }[]).map((f) => f.path);
      // The paper sits in ai-stuff; earlier specs may leave another project open.
      await openProject(app, PAPER.slice(0, PAPER.indexOf("/")));
      await openRoute(app, "/papers");
      const files = await list();
      // A failed run leaves its stroke in the paper's annotations; restore them so it can't hide the next run's ink.
      const annotations = PAPER.replace(/\.paper\.md$/, ".annotations.json");
      const saved = await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>, annotations);
      await app.evaluate((e) => localStorage.setItem("wf:pdfEngine", e), engine);
      const fetched = await recordFetches(app);
      try {
        // Ink already on the page (from a killed run) hides new black ink in the pixel diff; draw on a clean page.
        if (saved !== null) {
          const clean = JSON.stringify((JSON.parse(saved) as { type: string }[]).filter((a) => a.type !== "ink"));
          await app.evaluate(([p, t]) => (window as any).weaveforge.writeVaultFile(p, t), [annotations, clean] as const);
        }
        // page=1: else the reader reopens where the paper was last read, and page 1 never paints.
        await openRoute(app, "/reader?paper=" + encodeURIComponent(PAPER) + "&page=1");
        const page = app.locator(".pdf-reader-page-row").first();
        // The page is an <img> (pdf-reader.tsx); the pen's canvas only mounts with the Pen tool.
        await expect(page.locator("img.pdf-reader-bitmap[src]").first()).toBeVisible({ timeout: 60_000 });
        await app.waitForTimeout(2_000);
        if (engine === "pdfium") {
          expect(await fetched("/pdfium.wasm"), "PDFium never loaded").toBe(true);
        }
        // The reader reopens where the paper was last read, and the pen mounts only on pages on screen.
        const pageNumber = app.getByRole("spinbutton", { name: "Page number" }).first();
        await pageNumber.fill("1");
        await pageNumber.press("Enter");
        await expect(page).toBeInViewport({ ratio: 0.3, timeout: 10_000 });
        await app.getByRole("button", { name: "Pen (P)" }).first().click();
        // The pen's sheet mounts over the page once the tool is on; its worker comes up a moment later.
        await page.locator(".pdf-reader-ink-pen canvas").waitFor({ timeout: 10_000 });
        await app.waitForTimeout(1_000);
        await recordPointers(app);
        scale = await dpr(app);
        // The row also holds the ruled margin beside the page; draw on the page's own bitmap.
        const pb = (await page.locator("img.pdf-reader-bitmap[src]").first().boundingBox())!;
        const b: Box = { x: Math.round(pb.x + pb.width / 2 - 150), y: Math.round(pb.y + 40), width: 300, height: 60 };
        const before = await shot(app, b);
        await pen(cdp, "mouseMoved", b.x + 20, b.y + 30);
        await stroke(cdp, line([b.x + 20, b.y + 30], [b.x + 260, b.y + 30], 25), { force: 0.8 });
        await app.waitForTimeout(500);
        const s = (v: number) => Math.round(v * scale);
        const after = await shot(app, b);
        const inked = await inkDiff(app, before, after);
        expect(inked.at(s(140), s(30), s(4)), "no ink on the PDF page").toBeGreaterThan(0);
        expect((await seen(app)).some((e) => e.type === "pointerdown" && e.pointerType === "pen")).toBe(true);
        await app.getByRole("button", { name: "Undo", exact: true }).first().click();
        await app.waitForTimeout(500);
        expect((await inkDiff(app, before, await shot(app, b))).at(s(140), s(30), s(4)), "undo left the ink").toBe(0);
        expect(warnings, "PDFium fell back to pdf.js").toEqual([]);
      } finally {
        await app.evaluate(() => localStorage.removeItem("wf:pdfEngine"));
        await app.waitForTimeout(1_500);
        if (saved !== null) await app.evaluate(([p, t]) => (window as any).weaveforge.writeVaultFile(p, t), [annotations, saved] as const);
        for (const added of (await list()).filter((p) => !files.includes(p)))
          await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), added);
      }
    });
  }
});
