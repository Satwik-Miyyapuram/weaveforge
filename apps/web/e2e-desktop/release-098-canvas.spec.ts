/**
 * 0.9.8 freeform page (canvas) in the running Dev app, used the way a person uses it. Every step is checked on
 * screen and in the saved `.canvas` file: the pen with the button up and down, the stroke while it is drawn, a tap,
 * colours and widths, undo and redo (bar and keys, and a new change dropping redo), a text card typed and then
 * typed over, a pasted picture, moving, nudging, resizing and deleting, the eraser, zoom, a change written by
 * something else while the page is open, an app reload, and the bar on one row in the Editor and on Notes.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, openInProject, openRoute, test } from "./dev-app";

// Selector and file sources (apps/web/src/features/canvas):
// - Bar `role="toolbar" aria-label="Canvas"`, Mode buttons Select/Type/Pen/Eraser: ui/canvas-editor.tsx:656,
//   ui/canvas-modes.tsx:15-18; Undo/Redo/Zoom: canvas-editor.tsx:665-675; quick colours and `Pen <w> px`: ui/canvas-bar.tsx:48.
// - Presses: canvas-editor.tsx:390-520 (pen draft, eraser, select-press move, type); keys: application/canvas-keys.ts.
// - Strokes `path.canvas-ink__stroke`, the one being drawn adds `--draft`: ui/canvas-ink.tsx:57-107; saved as top-level
//   `wfInk`. Cards `.canvas-node--<kind>[data-node-id]`, `img.canvas-node__picture`, resize `[data-resize]`: ui/canvas-nodes.tsx.
// - A canvas note's id is its file path (features/notes/infrastructure/file-note-repo.ts:173); Notes opens `?page=<id>`.

const NAME = `e2e-canvas-${Date.now()}`;
const TEXT = "hello canvas card";
const OVER = "typed over";
const OUTSIDE = "written outside";
const TOOLBAR_MAX_HEIGHT = 60;

type Node = { id: string; type: string; text?: string; file?: string; x: number; y: number; width: number; height: number };
type Saved = { nodes: Node[]; edges?: unknown[]; wfInk?: { id?: string; c?: string; w?: number }[] };

async function saved(app: Page, path: string): Promise<Saved> {
  const text = await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>, path);
  return JSON.parse(text ?? "{}") as Saved;
}
const inkSaved = async (app: Page, path: string) => (await saved(app, path)).wfInk?.length ?? 0;
const nodesSaved = async (app: Page, path: string, type: string) => (await saved(app, path)).nodes.filter((n) => n.type === type);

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

const bar = (app: Page) => app.getByRole("toolbar", { name: "Canvas", exact: true }).first();
const surface = (app: Page) => app.locator(".canvas-surface").first();
const strokes = (app: Page) => surface(app).locator("path.canvas-ink__stroke:not(.canvas-ink__stroke--draft)");
const draft = (app: Page) => surface(app).locator("path.canvas-ink__stroke--draft");
const textCard = (app: Page, text: string) => surface(app).locator(".canvas-node--text", { hasText: text });
const picture = (app: Page) => surface(app).locator("img.canvas-node__picture");
const button = (app: Page, name: string) => bar(app).getByRole("button", { name, exact: true });

/** A screen point at fractions of the surface's box. */
async function at(app: Page, f: [number, number]): Promise<[number, number]> {
  const box = (await surface(app).boundingBox())!;
  return [box.x + box.width * f[0], box.y + box.height * f[1]];
}

/** A mouse drag across the surface, from and to fractions of its box, in small steps like a hand. */
async function drag(app: Page, from: [number, number], to: [number, number]) {
  await app.mouse.move(...(await at(app, from)));
  await app.mouse.down();
  await app.mouse.move(...(await at(app, to)), { steps: 20 });
  await app.mouse.up();
}

async function mode(app: Page, name: "Select" | "Type" | "Pen" | "Eraser") {
  await bar(app).getByRole("group", { name: "Mode" }).getByRole("button", { name, exact: true }).click();
}

/** The middle of a locator on screen. */
async function middle(target: Locator): Promise<[number, number]> {
  const b = (await target.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
}

/** Expected count of strokes, on screen and in the file. */
async function expectInk(app: Page, path: string, n: number) {
  await expect(strokes(app)).toHaveCount(n);
  await expect.poll(() => inkSaved(app, path), { timeout: 10_000 }).toBe(n);
}

test.describe.serial("0.9.8 freeform page, every gesture", () => {
  let path = "";
  const errors: string[] = [];

  test.afterAll(async ({ dev }) => {
    const app = dev.contexts()[0]!.pages()[0]!;
    if (path) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path).catch(() => undefined);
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
    await expect(bar(app)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await canvasFiles(app)).filter((p) => !before.includes(p)).length, { timeout: 15_000 }).toBe(1);
    path = (await canvasFiles(app)).find((p) => !before.includes(p))!;
    expect((await bar(app).boundingBox())?.height ?? Infinity).toBeLessThan(TOOLBAR_MAX_HEIGHT);
    await expect(button(app, "Undo")).toBeDisabled();
    await expect(button(app, "Redo")).toBeDisabled();
  });

  test("with the pen up, moving over the page leaves no ink", async ({ app }) => {
    await mode(app, "Pen");
    await app.mouse.move(...(await at(app, [0.1, 0.1])));
    await app.mouse.move(...(await at(app, [0.6, 0.5])), { steps: 15 });
    await expect(draft(app)).toHaveCount(0);
    await expect(strokes(app)).toHaveCount(0);
    expect(await inkSaved(app, path)).toBe(0);
  });

  test("the stroke shows while it is drawn and grows with the pen, then lands once on pen up", async ({ app }) => {
    await app.mouse.move(...(await at(app, [0.2, 0.3])));
    await app.mouse.down();
    await app.mouse.move(...(await at(app, [0.3, 0.31])), { steps: 8 });
    await expect(draft(app)).toHaveCount(1);
    const early = (await draft(app).boundingBox())!.width;
    expect(early).toBeGreaterThan(0);
    await app.mouse.move(...(await at(app, [0.5, 0.35])), { steps: 12 });
    expect((await draft(app).boundingBox())!.width).toBeGreaterThan(early);
    // Nothing is committed or saved while the pen is still down.
    await expect(strokes(app)).toHaveCount(0);
    expect(await inkSaved(app, path)).toBe(0);
    await app.mouse.up();
    await expect(draft(app)).toHaveCount(0);
    await expectInk(app, path, 1);
    await expect(button(app, "Undo")).toBeEnabled();
  });

  test("pen down again starts a new stroke in the chosen colour and width, never joined to the last", async ({ app }) => {
    const swatches = bar(app).getByRole("group", { name: "Quick colours" }).getByRole("button", { name: /^Ink colour: / });
    // The chosen colour persists in the workspace settings, so pick one not in use now.
    const other = swatches.and(app.locator('[aria-pressed="false"]')).first();
    const label = (await other.getAttribute("aria-label"))!;
    await other.click();
    await expect(swatches.and(app.getByLabel(label, { exact: true }))).toHaveAttribute("aria-pressed", "true");
    // Widths persist per colour too, so pick one the first stroke did not use.
    const firstWidth = (await saved(app, path)).wfInk![0]!.w;
    const width = [16, 8, 4].find((w) => w !== firstWidth)!;
    await button(app, `Pen ${width} px`).click();
    await drag(app, [0.2, 0.6], [0.6, 0.65]);
    await expectInk(app, path, 2);
    const [first, second] = (await saved(app, path)).wfInk!;
    expect(second!.w).toBe(width);
    expect(second!.w).not.toBe(first!.w);
    expect(second!.c).not.toBe(first!.c);
    // The two strokes are apart on screen: the first ends well above where the second starts.
    const [a, b] = [(await strokes(app).nth(0).boundingBox())!, (await strokes(app).nth(1).boundingBox())!];
    expect(a.y + a.height).toBeLessThan(b.y);
  });

  test("a tap with the pen leaves a visible dot", async ({ app }) => {
    await app.mouse.move(...(await at(app, [0.85, 0.85])));
    await app.mouse.down();
    await app.mouse.up();
    await expectInk(app, path, 3);
    const dot = (await strokes(app).nth(2).boundingBox())!;
    expect(dot.width).toBeGreaterThan(0);
    expect(dot.height).toBeGreaterThan(0);
  });

  test("undo and redo, from the bar and from the keyboard, move the ink and the file together", async ({ app }) => {
    await button(app, "Undo").click();
    await expectInk(app, path, 2);
    await button(app, "Undo").click();
    await expectInk(app, path, 1);
    await button(app, "Redo").click();
    await expectInk(app, path, 2);
    await app.keyboard.press("Control+z");
    await expectInk(app, path, 1);
    await app.keyboard.press("Control+y");
    await expectInk(app, path, 2);
    await app.keyboard.press("Control+Shift+z");
    await expectInk(app, path, 3);
    await expect(button(app, "Redo")).toBeDisabled();
    // Undo, then a new change: redo has nothing left to bring back.
    await app.keyboard.press("Control+z");
    await expectInk(app, path, 2);
    await expect(button(app, "Redo")).toBeEnabled();
    await app.mouse.move(...(await at(app, [0.85, 0.85])));
    await app.mouse.down();
    await app.mouse.up();
    await expectInk(app, path, 3);
    await expect(button(app, "Redo")).toBeDisabled();
  });

  test("Type puts a text card where clicked, and the typed text is saved", async ({ app }) => {
    await mode(app, "Type");
    await app.mouse.click(...(await at(app, [0.7, 0.15])));
    const card = surface(app).locator(".canvas-node--text").last();
    await expect(card.locator(".cm-content")).toBeFocused({ timeout: 10_000 });
    await app.keyboard.type(TEXT);
    await app.keyboard.press("Escape");
    await expect(textCard(app, TEXT)).toBeVisible();
    await expect.poll(async () => (await nodesSaved(app, path, "text")).map((n) => n.text), { timeout: 10_000 }).toEqual([TEXT]);
    // Ink typed into the card never reached the page's keys: the strokes are all still there.
    await expectInk(app, path, 3);
  });

  test("typing over a card's text replaces it, and undo and redo swap the old and new text", async ({ app }) => {
    await mode(app, "Select");
    await textCard(app, TEXT).locator(".canvas-node__body").dblclick();
    const editor = textCard(app, TEXT).locator(".cm-content");
    await expect(editor).toBeFocused({ timeout: 10_000 });
    await app.keyboard.press("Control+a");
    await app.keyboard.type(OVER);
    await app.keyboard.press("Escape");
    await expect(textCard(app, OVER)).toBeVisible();
    await expect(textCard(app, TEXT)).toHaveCount(0);
    await expect.poll(async () => (await nodesSaved(app, path, "text")).map((n) => n.text), { timeout: 10_000 }).toEqual([OVER]);
    await button(app, "Undo").click();
    await expect(textCard(app, TEXT)).toBeVisible();
    await expect.poll(async () => (await nodesSaved(app, path, "text")).map((n) => n.text), { timeout: 10_000 }).toEqual([TEXT]);
    await button(app, "Redo").click();
    await expect(textCard(app, OVER)).toBeVisible();
    await expect.poll(async () => (await nodesSaved(app, path, "text")).map((n) => n.text), { timeout: 10_000 }).toEqual([OVER]);
  });

  test("a pasted picture shows as an image card and is saved as a file node", async ({ app }) => {
    await app.mouse.click(...(await at(app, [0.05, 0.95])));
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
  });

  test("undo takes the picture away and redo brings it back", async ({ app }) => {
    await button(app, "Undo").click();
    await expect(picture(app)).toHaveCount(0);
    await expect.poll(async () => (await nodesSaved(app, path, "file")).length, { timeout: 10_000 }).toBe(0);
    await button(app, "Redo").click();
    await expect(picture(app)).toHaveCount(1);
    await expect.poll(() => picture(app).evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBe(80);
    await expect.poll(async () => (await nodesSaved(app, path, "file")).length, { timeout: 10_000 }).toBe(1);
  });

  test("resizing the picture keeps its shape, and undo puts the old size back", async ({ app }) => {
    const card = surface(app).locator(".canvas-node--file").first();
    const before = (await nodesSaved(app, path, "file"))[0]!;
    await card.hover();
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

  test("dragging a card moves it, arrows nudge it, and undo walks it back", async ({ app }) => {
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
    await app.keyboard.press("Control+z");
    await app.keyboard.press("Control+z");
    await app.keyboard.press("Control+z");
    await expect.poll(async () => (await nodesSaved(app, path, "text"))[0], { timeout: 10_000 }).toMatchObject({ x: start.x, y: start.y });
    // The text itself was never touched by the moves.
    expect((await nodesSaved(app, path, "text"))[0]!.text).toBe(OVER);
  });

  test("a stroke picked in Select mode goes with Delete and comes back with undo", async ({ app }) => {
    await app.mouse.click(...(await at(app, [0.35, 0.325])));
    await app.keyboard.press("Delete");
    await expectInk(app, path, 2);
    await app.keyboard.press("Control+z");
    await expectInk(app, path, 3);
  });

  test("the eraser removes only the stroke it crosses, as one step undo restores", async ({ app }) => {
    const ids = async () => ((await saved(app, path)).wfInk ?? []).map((s) => s.id).sort();
    const all = await ids();
    await mode(app, "Eraser");
    await drag(app, [0.35, 0.2], [0.35, 0.45]);
    await expectInk(app, path, 2);
    await expect(textCard(app, OVER)).toBeVisible();
    await expect(picture(app)).toHaveCount(1);
    await button(app, "Undo").click();
    await expectInk(app, path, 3);
    expect(await ids()).toEqual(all);
    await button(app, "Redo").click();
    await expectInk(app, path, 2);
    await mode(app, "Select");
  });

  test("zoom scales what is on screen and never the file", async ({ app }) => {
    const file = JSON.stringify(await saved(app, path));
    const before = (await strokes(app).first().boundingBox())!.width;
    await button(app, "Zoom in").click();
    await expect.poll(async () => (await strokes(app).first().boundingBox())!.width).toBeGreaterThan(before * 1.2);
    await button(app, "Zoom out").click();
    await expect.poll(async () => Math.round((await strokes(app).first().boundingBox())!.width)).toBe(Math.round(before));
    await app.waitForTimeout(1_000);
    expect(JSON.stringify(await saved(app, path))).toBe(file);
  });

  test("a change written to the file from outside shows on the open page, and the next edit keeps it", async ({ app }) => {
    const doc = await saved(app, path);
    doc.nodes.push({ id: "e2eoutside00001", type: "text", text: OUTSIDE, x: -400, y: -300, width: 200, height: 60 });
    // Written on disk, as another program would; a write through the app is its own and never shows as outside.
    const root = await app.evaluate(async () => ((await (window as any).weaveforge.vaultRoot()) as { path: string } | null)?.path);
    expect(root, "Dev has a workspace folder").toBeTruthy();
    await writeFile(join(root as string, ...path.split("/")), JSON.stringify(doc, null, "\t"), "utf8");
    await expect(textCard(app, OUTSIDE)).toHaveCount(1, { timeout: 20_000 });
    await mode(app, "Pen");
    await drag(app, [0.1, 0.8], [0.3, 0.85]);
    await expectInk(app, path, 3);
    const texts = (await nodesSaved(app, path, "text")).map((n) => n.text).sort();
    expect(texts).toEqual([OUTSIDE, OVER].sort());
    await mode(app, "Select");
  });

  test("after an app reload the page comes back exactly as left", async ({ app }) => {
    const file = await saved(app, path);
    await app.reload();
    await openRoute(app, `/notes?page=${encodeURIComponent(path)}`);
    await expect(bar(app)).toBeVisible({ timeout: 30_000 });
    await expect(strokes(app)).toHaveCount(file.wfInk!.length);
    await expect(textCard(app, OVER)).toBeVisible();
    await expect(textCard(app, OUTSIDE)).toHaveCount(1);
    await expect.poll(() => picture(app).evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 }).toBe(80);
    expect(await saved(app, path)).toEqual(file);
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
