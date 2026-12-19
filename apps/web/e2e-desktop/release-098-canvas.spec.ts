/**
 * Freeform page (canvas) in the running Dev app, used the way a person uses it. Every step is checked on screen and
 * in the saved files: a pen stroke, a text box typed and then typed over, the bar's Undo and Redo across cards and
 * ink, a pasted picture, moving, nudging, resizing and deleting, zoom, a change written by something else while the
 * page is open, an app reload, and the bar on one row in the Editor and on Notes.
 * Pen strokes, colours and widths in detail are release-098-pen.spec.ts; empty input and the More menu are
 * explore-canvas.spec.ts.
 *
 * Selectors:
 * - ink/ui/ink-bar.tsx: toolbar "Ink tools" inside the tab's toolbar "Document", radiogroup "Drawing tools"
 *   (Select (V), Pen (P), …), Undo, Redo. ink/ui/ink-bar-view.tsx: Insert → "Text box", Zoom in, Zoom out.
 * - canvas/ui/canvas-editor.tsx: page "Freeform page" (`.canvas-editor`), paste turns a picture into a card.
 * - canvas/ui/canvas-board-layer.tsx, canvas-nodes.tsx: cards `.canvas-node--<kind>`, `img.canvas-node__picture`,
 *   resize `[data-resize]`, editor `.cm-content`.
 * - Ink is drawn on an HTML canvas and saved as `.inkb` files under `<page>.canvas.ink/`, not in the `.canvas` file.
 * - A canvas note's id is its file path (features/notes/infrastructure/file-note-repo.ts); Notes opens `?page=<id>`.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, openInProject, openRoute, test } from "./dev-app";

const NAME = `e2e-canvas-${Date.now()}`;
const TEXT = "hello canvas card";
const OVER = "typed over";
const OUTSIDE = "written outside";
const TOOLBAR_MAX_HEIGHT = 60;

type Node = { id: string; type: string; text?: string; file?: string; x: number; y: number; width: number; height: number };
type Saved = { nodes: Node[]; edges?: unknown[] };
type Box = { x: number; y: number; width: number; height: number };

async function saved(app: Page, path: string): Promise<Saved> {
  const text = await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>, path);
  return JSON.parse(text || '{"nodes":[]}') as Saved;
}
const nodesSaved = async (app: Page, path: string, type: string) => (await saved(app, path)).nodes.filter((n) => n.type === type);
const texts = async (app: Page, path: string) => (await nodesSaved(app, path, "text")).map((n) => n.text);

/** Every `.canvas` file in the vault. */
function canvasFiles(app: Page): Promise<string[]> {
  return app.evaluate(async () => {
    const wf = (window as any).weaveforge;
    const found: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 6) return;
      for (const e of (await wf.listVaultFiles(dir)) ?? []) {
        const last = e.path.split("/").pop() ?? "";
        if (last.startsWith(".")) continue;
        if (e.kind === "dir") await walk(e.path, depth + 1);
        else if (last.endsWith(".canvas")) found.push(e.path);
      }
    };
    await walk("", 0);
    return found;
  });
}

/** `.inkb` files under the page's stroke folder. */
function inkFiles(app: Page, path: string): Promise<number> {
  return app.evaluate(async (dir) => {
    const wf = (window as any).weaveforge;
    let count = 0;
    const walk = async (d: string, depth: number) => {
      if (depth > 3) return;
      let entries: { path: string; kind: string }[] = [];
      try {
        entries = (await wf.listVaultFiles(d)) ?? [];
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.kind === "dir") await walk(e.path, depth + 1);
        else if (e.path.endsWith(".inkb")) count++;
      }
    };
    await walk(dir, 0);
    return count;
  }, `${path}.ink`);
}

const bar = (app: Page) => app.getByRole("toolbar", { name: "Ink tools", exact: true }).first();
const editorBar = (app: Page) => app.getByRole("toolbar", { name: "Document" }).getByRole("toolbar", { name: "Ink tools", exact: true }).first();
const page = (app: Page) => app.locator(".canvas-editor").first();
const textCard = (app: Page, text: string) => page(app).locator(".canvas-node--text", { hasText: text });
const picture = (app: Page) => page(app).locator("img.canvas-node__picture");
const button = (app: Page, name: string) => bar(app).getByRole("button", { name, exact: true });

async function tool(app: Page, name: "Select (V)" | "Pen (P)") {
  await bar(app).getByRole("radiogroup", { name: "Drawing tools" }).getByRole("button", { name, exact: true }).click();
}

/** A screen point at fractions of the page's box. */
async function at(app: Page, f: [number, number]): Promise<[number, number]> {
  const box = (await page(app).boundingBox())!;
  return [box.x + box.width * f[0], box.y + box.height * f[1]];
}

/** A mouse drag across the page, from and to fractions of its box, in small steps like a hand. */
async function drag(app: Page, from: [number, number], to: [number, number]) {
  await app.mouse.move(...(await at(app, from)));
  await app.mouse.down();
  await app.mouse.move(...(await at(app, to)), { steps: 20 });
  await app.mouse.up();
}

/** The middle of a locator on screen. */
async function middle(target: Locator): Promise<[number, number]> {
  const b = (await target.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
}

/** A band of the page where test strokes are drawn, clear of the cards. */
async function inkBand(app: Page): Promise<Box> {
  const [x0, y0] = await at(app, [0.15, 0.55]);
  const [x1, y1] = await at(app, [0.65, 0.7]);
  return { x: Math.round(x0), y: Math.round(y0), width: Math.round(x1 - x0), height: Math.round(y1 - y0) };
}
const shot = (app: Page, box: Box) => app.screenshot({ clip: box, animations: "disabled" });

test.describe.serial("freeform page, every gesture", () => {
  let path = "";
  let blank: Buffer;
  let inked: Buffer;
  let strokes = 0;
  const errors: string[] = [];

  test.afterAll(async ({ dev }) => {
    const app = dev.contexts()[0]!.pages()[0]!;
    if (path) {
      await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), `${path}.ink`).catch(() => undefined);
      await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path).catch(() => undefined);
    }
  });

  test("a new page opens with its bar on one row in the Editor", async ({ app }) => {
    app.on("pageerror", (err) => errors.push(err.message));
    const before = await canvasFiles(app);
    await openInProject(app, "/workspace");
    const show = app.getByRole("button", { name: "Show explorer", exact: true });
    const create = app.getByRole("button", { name: "New page", exact: true });
    await show.or(create).first().waitFor({ timeout: 30_000 });
    if (await show.isVisible()) await show.click();
    await create.first().click();
    const input = app.locator("input.explorer-inline-title");
    await input.fill(NAME);
    await input.press("Enter");
    await expect(editorBar(app)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await canvasFiles(app)).filter((p) => !before.includes(p)).length, { timeout: 15_000 }).toBe(1);
    path = (await canvasFiles(app)).find((p) => !before.includes(p))!;
    expect((await editorBar(app).boundingBox())?.height ?? Infinity).toBeLessThan(TOOLBAR_MAX_HEIGHT);
    await expect(button(app, "Undo")).toBeDisabled();
    await expect(button(app, "Redo")).toBeDisabled();
  });

  test("a pen stroke shows on the page and saves an ink file, leaving the cards alone", async ({ app }) => {
    const band = await inkBand(app);
    blank = await shot(app, band);
    await tool(app, "Pen (P)");
    await drag(app, [0.2, 0.6], [0.6, 0.65]);
    await expect.poll(async () => (await shot(app, band)).equals(blank), { timeout: 10_000, message: "stroke on screen" }).toBe(false);
    inked = await shot(app, band);
    await expect.poll(() => inkFiles(app, path), { timeout: 15_000 }).toBeGreaterThan(0);
    strokes = await inkFiles(app, path);
    expect((await saved(app, path)).nodes).toEqual([]);
    await expect(button(app, "Undo")).toBeEnabled();
    await button(app, "Undo").click();
    await expect.poll(async () => (await shot(app, band)).equals(blank), { timeout: 10_000, message: "undo clears it" }).toBe(true);
    await button(app, "Redo").click();
    await expect.poll(async () => (await shot(app, band)).equals(inked), { timeout: 10_000, message: "redo brings it back" }).toBe(true);
  });

  test("Insert → Text box puts a card where clicked, and the typed text is saved", async ({ app }) => {
    await button(app, "Insert").click();
    await app.getByRole("menu", { name: "Insert" }).getByText("Text box", { exact: true }).click();
    await app.mouse.click(...(await at(app, [0.7, 0.15])));
    const card = page(app).locator(".canvas-node--text").last();
    await expect(card.locator(".cm-content")).toBeFocused({ timeout: 10_000 });
    await app.keyboard.type(TEXT);
    await app.keyboard.press("Escape");
    await expect(textCard(app, TEXT)).toBeVisible();
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([TEXT]);
    // The ink was not touched by the card: its files are as they were, and the stroke still shows. The band is not
    // compared pixel for pixel, since a redraw of the same stroke can antialias a little differently.
    expect(await inkFiles(app, path)).toBe(strokes);
    expect((await shot(app, await inkBand(app))).equals(blank)).toBe(false);
  });

  test("typing over a card's text replaces it, and the bar's Undo and Redo swap the old and new text", async ({ app }) => {
    await tool(app, "Select (V)");
    await textCard(app, TEXT).locator(".canvas-node__body").dblclick();
    await expect(textCard(app, TEXT).locator(".cm-content")).toBeFocused({ timeout: 10_000 });
    await app.keyboard.press("Control+a");
    await app.keyboard.type(OVER);
    await app.keyboard.press("Escape");
    await expect(textCard(app, OVER)).toBeVisible();
    await expect(textCard(app, TEXT)).toHaveCount(0);
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([OVER]);
    await button(app, "Undo").click();
    await expect(textCard(app, TEXT)).toBeVisible();
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([TEXT]);
    await button(app, "Redo").click();
    await expect(textCard(app, OVER)).toBeVisible();
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([OVER]);
  });

  test("after a card change then a stroke, Undo takes the stroke first and the card next, and Redo puts both back", async ({ app }) => {
    const band = await inkBand(app);
    // The band holds the first stroke; draw a second across it after the card change.
    await tool(app, "Pen (P)");
    const before = await shot(app, band);
    await drag(app, [0.2, 0.67], [0.6, 0.58]);
    await expect.poll(async () => (await shot(app, band)).equals(before), { timeout: 10_000 }).toBe(false);
    await button(app, "Undo").click();
    await expect.poll(async () => (await shot(app, band)).equals(before), { timeout: 10_000, message: "ink went first" }).toBe(true);
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([OVER]);
    await button(app, "Undo").click();
    await expect.poll(() => texts(app, path), { timeout: 10_000, message: "card went next" }).toEqual([TEXT]);
    await button(app, "Redo").click();
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([OVER]);
    await button(app, "Redo").click();
    await expect.poll(async () => (await shot(app, band)).equals(before), { timeout: 10_000, message: "ink came back" }).toBe(false);
    await tool(app, "Select (V)");
  });

  test("a pasted picture shows as an image card; Undo takes it away and Redo brings it back", async ({ app }) => {
    await app.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 80;
      c.height = 60;
      const g = c.getContext("2d")!;
      g.fillStyle = "#1e6fb0";
      g.fillRect(0, 0, 80, 60);
      const blob = await new Promise<Blob>((done) => c.toBlob((b) => done(b!), "image/png"));
      const data = new DataTransfer();
      data.items.add(new File([blob], "e2e-picture.png", { type: "image/png" }));
      document.querySelector(".canvas-editor")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    });
    await expect(picture(app)).toHaveCount(1, { timeout: 15_000 });
    await expect.poll(() => picture(app).evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBe(80);
    await expect.poll(async () => (await nodesSaved(app, path, "file")).length, { timeout: 10_000 }).toBe(1);
    await button(app, "Undo").click();
    await expect(picture(app)).toHaveCount(0);
    await expect.poll(async () => (await nodesSaved(app, path, "file")).length, { timeout: 10_000 }).toBe(0);
    await button(app, "Redo").click();
    await expect(picture(app)).toHaveCount(1);
    await expect.poll(() => picture(app).evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBe(80);
    await expect.poll(async () => (await nodesSaved(app, path, "file")).length, { timeout: 10_000 }).toBe(1);
  });

  test("resizing the picture keeps its shape, and Undo puts the old size back", async ({ app }) => {
    const card = page(app).locator(".canvas-node--file").first();
    const before = (await nodesSaved(app, path, "file"))[0]!;
    await card.click();
    const [hx, hy] = await middle(card.locator("[data-resize]"));
    await app.mouse.move(hx, hy);
    await app.mouse.down();
    await app.mouse.move(hx + 80, hy + 80, { steps: 10 });
    await app.mouse.up();
    await expect.poll(async () => (await nodesSaved(app, path, "file"))[0]!.width, { timeout: 10_000 }).toBeGreaterThan(before.width);
    const after = (await nodesSaved(app, path, "file"))[0]!;
    expect(Math.abs(after.width / after.height - before.width / before.height)).toBeLessThan(0.05);
    await button(app, "Undo").click();
    await expect.poll(async () => (await nodesSaved(app, path, "file"))[0]!.width, { timeout: 10_000 }).toBe(before.width);
  });

  test("dragging a card moves it, arrows nudge it, and Ctrl+Z walks it back", async ({ app }) => {
    const start = (await nodesSaved(app, path, "text"))[0]!;
    const [cx, cy] = await middle(textCard(app, OVER));
    await app.mouse.move(cx, cy);
    await app.mouse.down();
    await app.mouse.move(cx - 60, cy + 40, { steps: 10 });
    await app.mouse.up();
    await expect.poll(async () => (await nodesSaved(app, path, "text"))[0]!.x, { timeout: 10_000 }).toBeLessThan(start.x);
    const moved = (await nodesSaved(app, path, "text"))[0]!;
    expect(moved.y).toBeGreaterThan(start.y);
    await app.keyboard.press("Shift+ArrowRight");
    await expect.poll(async () => (await nodesSaved(app, path, "text"))[0]!.x, { timeout: 10_000 }).toBe(moved.x + 10);
    await app.keyboard.press("ArrowDown");
    await expect.poll(async () => (await nodesSaved(app, path, "text"))[0]!.y, { timeout: 10_000 }).toBe(moved.y + 1);
    for (let i = 0; i < 3; i++) await app.keyboard.press("Control+z");
    await expect.poll(async () => (await nodesSaved(app, path, "text"))[0], { timeout: 10_000 }).toMatchObject({ x: start.x, y: start.y });
    // The text itself was never touched by the moves.
    expect((await nodesSaved(app, path, "text"))[0]!.text).toBe(OVER);
  });

  test("a selected card goes with Delete and comes back with Ctrl+Z", async ({ app }) => {
    const [cx, cy] = await middle(textCard(app, OVER));
    // A short drag selects the card without starting to edit its text.
    await app.mouse.move(cx, cy);
    await app.mouse.down();
    await app.mouse.move(cx + 6, cy, { steps: 3 });
    await app.mouse.up();
    await app.keyboard.press("Delete");
    await expect(textCard(app, OVER)).toHaveCount(0);
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([]);
    await app.keyboard.press("Control+z");
    await expect(textCard(app, OVER)).toBeVisible();
    await expect.poll(() => texts(app, path), { timeout: 10_000 }).toEqual([OVER]);
  });

  test("zoom scales what is on screen and never the file", async ({ app }) => {
    const file = JSON.stringify(await saved(app, path));
    const before = (await textCard(app, OVER).boundingBox())!.width;
    await button(app, "Zoom in").click();
    await expect.poll(async () => (await textCard(app, OVER).boundingBox())!.width).toBeGreaterThan(before * 1.05);
    await button(app, "Zoom out").click();
    await expect.poll(async () => Math.round((await textCard(app, OVER).boundingBox())!.width)).toBe(Math.round(before));
    await app.waitForTimeout(1_000);
    expect(JSON.stringify(await saved(app, path))).toBe(file);
  });

  test("a change written to the file from outside shows on the open page, and the next edit keeps it", async ({ app }) => {
    const doc = await saved(app, path);
    doc.nodes.push({ id: "e2eoutside00001", type: "text", text: OUTSIDE, x: 40, y: 40, width: 200, height: 60 });
    // Written on disk, as another program would; a write through the app is its own and never shows as outside.
    const root = await app.evaluate(async () => ((await (window as any).weaveforge.vaultRoot()) as { path: string } | null)?.path);
    expect(root, "Dev has a workspace folder").toBeTruthy();
    await writeFile(join(root as string, ...path.split("/")), JSON.stringify(doc, null, "\t"), "utf8");
    await expect(textCard(app, OUTSIDE)).toHaveCount(1, { timeout: 20_000 });
    const start = (await nodesSaved(app, path, "text")).find((n) => n.text === OVER)!;
    const [cx, cy] = await middle(textCard(app, OVER));
    await app.mouse.move(cx, cy);
    await app.mouse.down();
    await app.mouse.move(cx + 30, cy, { steps: 5 });
    await app.mouse.up();
    await expect.poll(async () => (await nodesSaved(app, path, "text")).find((n) => n.text === OVER)!.x, { timeout: 10_000 }).toBeGreaterThan(start.x);
    expect((await texts(app, path)).sort()).toEqual([OUTSIDE, OVER].sort());
  });

  test("after an app reload the page comes back exactly as left", async ({ app }) => {
    await app.waitForTimeout(1_000);
    const file = await saved(app, path);
    await app.reload();
    await openRoute(app, `/notes?page=${encodeURIComponent(path)}`);
    await expect(bar(app)).toBeVisible({ timeout: 30_000 });
    await expect(textCard(app, OVER)).toBeVisible();
    await expect(textCard(app, OUTSIDE)).toHaveCount(1);
    await expect.poll(() => picture(app).evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBe(80);
    expect(await saved(app, path)).toEqual(file);
    await expect.poll(() => inkFiles(app, path), { timeout: 10_000 }).toBeGreaterThan(0);
  });

  test("on the Notes screen the bar stays on one row", async ({ app }) => {
    expect((await bar(app).boundingBox())?.height ?? Infinity).toBeLessThan(TOOLBAR_MAX_HEIGHT);
    const off = await bar(app).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      return [...el.querySelectorAll("button")]
        .map((b) => b.getBoundingClientRect())
        .filter((b) => b.width > 0)
        .filter((b) => Math.abs(b.top + b.height / 2 - mid) > 12).length;
    });
    expect(off).toBe(0);
    expect(errors).toEqual([]);
  });
});
