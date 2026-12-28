/**
 * Freeform page corners that release-098-canvas.spec.ts leaves out: keys and modes on an empty page, zoom at its
 * limits, and every add in the bar's More menu (Text card, Group, Note or file…, Link…) with empty input, Escape and
 * a real value, each checked in the saved `.canvas` file and undone again.
 * Excalidraw Import and Export are left alone: they open the system file dialogs.
 * Writes only inside the scratch project `e2e-explore-canvas`, made on the first test and deleted after the last.
 *
 * Selectors:
 * - canvas/ui/canvas-editor.tsx: page "Freeform page" (`.canvas-editor`) holding the add forms
 *   "Note or file path" + "Add file" and "Web address" + "Add link". The ink bar sits in the tab's
 *   toolbar "Document", outside the page.
 * - canvas/ui/canvas-bar.tsx: More menu items "Text card", "Group", "Note or file…", "Link…".
 * - ink/ui/ink-bar.tsx: toolbar "Ink tools", group "Drawing tools" (Select (V), Pen (P), Highlighter (H),
 *   Eraser (E), Lasso (L)), Undo, Redo. ink/ui/ink-bar-view.tsx: Zoom out, Zoom in, level "Zoom, fit and rotate".
 * - ink/ui/ink-bar-more.tsx: More button "More ink options", menu "More ink options".
 * - crates/wf-ink/src/zoom.rs: ink zoom is held between 50% and 400%.
 * - Strokes live in `<page>.canvas.ink/`, not in the `.canvas` file.
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { currentProject, deleteProject, expect, openProject, openRoute, test } from "./dev-app";
import { createProject, devPage, showExplorer } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-canvas";
const PAGE = "Explore page";

type Saved = { nodes: { type: string; file?: string; url?: string }[] };

const bar = (app: Page) => app.getByRole("toolbar", { name: "Document" }).getByRole("toolbar", { name: "Ink tools", exact: true }).first();
const button = (app: Page, name: string) => bar(app).getByRole("button", { name, exact: true });
const zoomText = (app: Page) => button(app, "Zoom, fit and rotate");

/** The scratch page's `.canvas` file, found by walking the scratch project. */
function pageFile(app: Page): Promise<string | null> {
  return app.evaluate(async (root) => {
    const wf = (window as any).weaveforge;
    let level = [root];
    for (let depth = 0; depth < 6 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          if (e.kind === "dir") next.push(e.path);
          else if (e.path.endsWith(".canvas")) return e.path;
        }
      }
      level = next;
    }
    return null;
  }, SCRATCH);
}

/** Files in the page's stroke folder; none while nothing is drawn. */
async function inkFiles(app: Page): Promise<number> {
  const path = await pageFile(app);
  if (!path) return 0;
  return app.evaluate(async (dir) => {
    try {
      return ((await (window as any).weaveforge.listVaultFiles(dir)) as unknown[]).length;
    } catch {
      return 0;
    }
  }, `${path}.ink`);
}

async function saved(app: Page): Promise<Saved> {
  const path = await pageFile(app);
  const text = path ? await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>, path) : null;
  return JSON.parse(text || '{"nodes":[]}') as Saved;
}

const nodeTypes = async (app: Page) => (await saved(app)).nodes.map((n) => n.type).sort();

/** Opens the scratch page, making it on first use. */
async function openPage(app: Page): Promise<void> {
  await openRoute(app, "/workspace");
  await showExplorer(app);
  const row = app.getByRole("treeitem").filter({ hasText: PAGE }).first();
  if (await row.count()) {
    await row.click();
  } else {
    await app.getByRole("button", { name: "New page", exact: true }).first().click();
    const input = app.locator("input.explorer-inline-title");
    await input.fill(PAGE);
    await input.press("Enter");
  }
  await expect(bar(app)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => pageFile(app), { timeout: 15_000 }).not.toBeNull();
}

async function insert(app: Page, item: string): Promise<void> {
  await button(app, "Insert").click();
  await app.getByRole("menu", { name: "Insert", exact: true }).getByRole("menuitem", { name: item, exact: true }).click();
}

/** Undo until the page holds no nodes, then check the file agrees. */
async function undoAll(app: Page): Promise<void> {
  for (let i = 0; i < 10 && (await button(app, "Undo").isEnabled()); i++) await button(app, "Undo").click();
  await expect.poll(() => nodeTypes(app), { timeout: 10_000, message: "undo empties the file" }).toEqual([]);
}

test.describe("freeform page explorer", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current !== SCRATCH) {
      startProject ??= current;
      await deleteProject(app, SCRATCH);
      await createProject(app, SCRATCH);
    }
    await openPage(app);
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  test("on an empty page every mode turns on, and Undo, Delete and Select all change nothing", async ({ app }) => {
    const errors = watchErrors(app);
    const tools = bar(app).getByRole("radiogroup", { name: "Drawing tools" });
    for (const name of ["Select (V)", "Pen (P)", "Highlighter (H)", "Eraser (E)", "Lasso (L)", "Select (V)"]) {
      await tools.getByRole("button", { name, exact: true }).click();
      await expect(tools.getByRole("button", { name, exact: true }), `${name} pressed`).toHaveAttribute("aria-pressed", "true");
    }
    await expect(button(app, "Undo")).toBeDisabled();
    await expect(button(app, "Redo")).toBeDisabled();
    await app.locator("[aria-label='Freeform page']").first().focus();
    for (const key of ["Control+z", "Control+y", "Control+a", "Delete", "Backspace", "Escape"]) await app.keyboard.press(key);
    await app.waitForTimeout(800);
    const file = await saved(app);
    expect(file.nodes, "no nodes").toEqual([]);
    expect(await inkFiles(app), "no ink").toBe(0);
    const issues = errors.take("canvas-empty-keys");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("zoom stops at 50% and 400%, and never touches the file", async ({ app }) => {
    const before = JSON.stringify(await saved(app));
    for (let i = 0; i < 15; i++) await button(app, "Zoom out").click();
    await expect(zoomText(app)).toHaveText("50%");
    for (let i = 0; i < 25; i++) await button(app, "Zoom in").click();
    await expect(zoomText(app)).toHaveText("400%");
    await app.waitForTimeout(800);
    expect(JSON.stringify(await saved(app)), "file unchanged by zoom").toBe(before);
    for (let i = 0; i < 6; i++) await button(app, "Zoom out").click();
  });

  test("Insert → Text box and Group each add one node, and undo takes them away", async ({ app }) => {
    const errors = watchErrors(app);
    await button(app, "Insert").click();
    await app.getByRole("menu", { name: "Insert", exact: true }).getByRole("menuitemradio", { name: "Text box", exact: true }).click();
    const board = app.locator(".canvas-board").first();
    const box = await board.boundingBox();
    expect(box).not.toBeNull();
    await app.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await app.keyboard.press("Escape");
    await expect.poll(() => nodeTypes(app), { timeout: 10_000 }).toEqual(["text"]);
    await insert(app, "Group");
    await expect.poll(() => nodeTypes(app), { timeout: 10_000 }).toEqual(["group", "text"]);
    await expect(app.locator(".canvas-node--group")).toHaveCount(1);
    await undoAll(app);
    const issues = errors.take("canvas-insert-add");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Insert → Note or file…: empty adds nothing, Escape closes, a path adds a file card", async ({ app }) => {
    const path = app.getByLabel("Note or file path", { exact: true });
    await insert(app, "Note or file…");
    await expect(path).toBeFocused();
    await app.getByRole("button", { name: "Add file", exact: true }).click();
    await path.fill("   ");
    await path.press("Enter");
    await app.waitForTimeout(500);
    expect(await nodeTypes(app), "blank path adds nothing").toEqual([]);
    await path.press("Escape");
    await expect(path).toHaveCount(0);

    await insert(app, "Note or file…");
    await path.fill("notes/does-not-exist.md");
    await path.press("Enter");
    await expect(path).toHaveCount(0);
    await expect.poll(async () => (await saved(app)).nodes.map((n) => n.file)).toEqual(["notes/does-not-exist.md"]);
    await undoAll(app);
  });

  test("Insert → Link…: empty adds nothing, Escape closes, an address adds a link card", async ({ app }) => {
    const address = app.getByLabel("Web address", { exact: true });
    await insert(app, "Link…");
    await expect(address).toBeFocused();
    await app.getByRole("button", { name: "Add link", exact: true }).click();
    await app.waitForTimeout(500);
    expect(await nodeTypes(app), "empty address adds nothing").toEqual([]);
    await address.press("Escape");
    await expect(address).toHaveCount(0);

    await insert(app, "Link…");
    await address.fill("https://example.org/a?b=c#d");
    await address.press("Enter");
    await expect(address).toHaveCount(0);
    await expect.poll(async () => (await saved(app)).nodes.map((n) => n.url)).toEqual(["https://example.org/a?b=c#d"]);
    await undoAll(app);
  });
});
