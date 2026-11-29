/**
 * 0.9.8 editors in the running Dev app: the Markdown Visual editing toggle keeps
 * typed text through a reload, and the freeform page's bar keeps its pen controls
 * in one row with a More menu that opens and closes.
 *
 * Selectors (all verified in apps/web/src, worktree wf-098-e2e):
 * - "Visual editing" toggle: IconButton `label="Visual editing"` in components/document-mode-switch.tsx:135,
 *   shown only in Text mode when `onVisual` is passed; the IconButton sets aria-label (components/button.tsx:63).
 *   Text mode button: `NAMES.edit = "Text"` in components/document-mode-switch.tsx:32.
 * - Markdown editor: `.pane-document` (hidden per pane) / `.cm-content` (editor-workspace/ui/pane-view.tsx:332).
 * - "New note" / "New page" buttons: editor-workspace/ui/explorer-panel.tsx:446 and :449.
 * - Name box for a new item: `input.explorer-inline-title` (editor-workspace/ui/explorer-glyphs.tsx:75).
 * - Canvas bar: `role="toolbar" aria-label="Canvas"` in features/canvas/ui/canvas-editor.tsx:656, portaled into the
 *   Editor's top toolbar (`.workspace-toolbar-doc`, workspace-toolbar.tsx:65) like the ink bar;
 *   its Mode group `aria-label="Mode"` at canvas-editor.tsx:657; the bar is built from canvas-bar.tsx
 *   (CanvasPenControls at canvas-editor.tsx:664, canvasMoreSections at canvas-bar.tsx:62).
 * - Quick colours: `role="group" aria-label="Quick colours"` in features/ink/ui/ink-quick-colours.tsx:30;
 *   swatches `label="Ink colour: <entry>"` at ink-quick-colours.tsx:34.
 * - Pen nib widths: `role="group" aria-label="Pen nib width"` in features/ink/ui/ink-bar.tsx:626;
 *   buttons labelled `Pen <w> px` (canvas-bar.tsx:48; widths `CANVAS_PEN_WIDTHS` at canvas-bar.tsx:14-15).
 * - More button: `ToolButton label="More ink options"` in features/ink/ui/ink-bar-more.tsx:146
 *   (ToolButton sets aria-label, components/controls.tsx:32).
 * - More menu: `role="menu" aria-label="More ink options"` in features/ink/ui/ink-bar-menus.tsx:171-172;
 *   sections `role="group"` (ink-bar-more.tsx:93) with items `role="menuitem"` (components/controls.tsx:48).
 * - Escape closes the menu: features/ink/ui/ink-bar-menus.tsx:97-99.
 */
import type { ConsoleMessage, Page } from "@playwright/test";
import { expect, findNoteFile, openInProject, test } from "./dev-app";

const TOOLBAR_MAX_HEIGHT = 60;

/** Visible note editor: the one CodeMirror that is not hidden. */
function visibleEditor(app: Page) {
  return app.locator(".pane-document:not([hidden]) .cm-content").first();
}

/** The text of the visible note editor, one line per CodeMirror line. */
function editorText(app: Page): Promise<string> {
  return app.evaluate(() =>
    [...document.querySelectorAll(".pane-document:not([hidden]) .cm-line")].map((l) => l.textContent ?? "").join("\n"),
  );
}

/** Creates a note in the explorer through the "New note" button and the name box. */
async function createNote(app: Page, name: string) {
  const show = app.getByRole("button", { name: "Show explorer", exact: true });
  const create = app.getByRole("button", { name: "New note", exact: true });
  await show.or(create).first().waitFor({ timeout: 30_000 });
  if (await show.isVisible()) await show.click();
  await create.click();
  const input = app.locator("input.explorer-inline-title");
  await input.fill(name);
  await input.press("Enter");
  await expect(app.getByRole("treeitem").filter({ hasText: name }).first()).toBeVisible({ timeout: 15_000 });
}

/** Every `.canvas` file in the vault, found the way findNoteFile walks it. */
function canvasFiles(app: Page): Promise<string[]> {
  return app.evaluate(async () => {
    const wf = (window as any).weaveforge;
    const found: string[] = [];
    let level = [""];
    for (let depth = 0; depth < 4 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          const last = e.path.split("/").pop() ?? "";
          if (last.startsWith(".")) continue;
          if (e.kind === "dir") next.push(e.path);
          else if (last.endsWith(".canvas")) found.push(e.path);
        }
      }
      level = next;
    }
    return found;
  });
}

test.describe("release 0.9.8 editors", () => {
  test.beforeEach(({ app }) => openInProject(app, "/workspace"));

  test("Markdown visual editing keeps typed text through a reload, with no page errors", async ({ app }) => {
    const name = `e2e-visual-${Date.now()}`;
    const line = `Visual line ${Date.now()} with **bold** text`;
    const errors: string[] = [];
    const consoleErrors: string[] = [];
    const onPageError = (err: Error) => {
      errors.push(err.message);
    };
    const onConsole = (msg: ConsoleMessage) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    };
    app.on("pageerror", onPageError);
    app.on("console", onConsole);

    let hit: string | null = null;
    try {
      await createNote(app, name);

      const visual = app.getByRole("button", { name: "Visual editing", exact: true }).first();
      await expect(visual).toBeVisible({ timeout: 20_000 });
      await visual.click();
      await expect(visual).toHaveAttribute("aria-pressed", "true");

      const editor = visibleEditor(app);
      await editor.click();
      await app.keyboard.type(line, { delay: 15 });

      await visual.click();
      await expect(visual).toHaveAttribute("aria-pressed", "false");
      expect(await editorText(app)).toContain("**bold**");

      hit = await findNoteFile(app, name);
      expect(hit, "note file not found in the vault").not.toBeNull();
      await expect
        .poll(() => app.evaluate((path) => (window as any).weaveforge.readVaultFile(path), hit as string), { timeout: 10_000 })
        .toContain("**bold**");

      await app.reload();
      await app.getByRole("treeitem").filter({ hasText: name }).first().click();
      await expect.poll(() => editorText(app), { timeout: 15_000 }).toContain("**bold**");

      expect(errors).toEqual([]);
    } finally {
      app.off("pageerror", onPageError);
      app.off("console", onConsole);
      if (hit === null) hit = await findNoteFile(app, name);
      if (hit !== null) {
        await app.evaluate((path) => (window as any).weaveforge.trashVaultFile(path), hit);
        await expect.poll(() => findNoteFile(app, name), { timeout: 10_000 }).toBeNull();
      }
    }
  });

  test("the freeform page bar keeps its pen controls in one row, and More opens and closes", async ({ app }) => {
    const name = `e2e-page-${Date.now()}`;
    const errors: string[] = [];
    const consoleErrors: string[] = [];
    const onPageError = (err: Error) => {
      errors.push(err.message);
    };
    const onConsole = (msg: ConsoleMessage) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    };
    app.on("pageerror", onPageError);
    app.on("console", onConsole);

    const before = await canvasFiles(app);
    try {
      await app.getByRole("button", { name: "New page", exact: true }).first().click();
      const input = app.locator("input.explorer-inline-title");
      await input.fill(name);
      await input.press("Enter");

      const bar = app.getByRole("toolbar", { name: "Canvas", exact: true });
      await expect(bar).toBeVisible({ timeout: 30_000 });
      // Same top row as the note and PDF ink bar, not below the breadcrumb.
      await expect(app.locator(".workspace-toolbar-doc").getByRole("toolbar", { name: "Canvas", exact: true })).toBeVisible();

      const barBox = await bar.boundingBox();
      expect(barBox?.height ?? Infinity).toBeLessThan(TOOLBAR_MAX_HEIGHT);

      const quick = bar.getByRole("group", { name: "Quick colours" });
      const nib = bar.getByRole("group", { name: "Pen nib width" });
      await expect(quick).toBeVisible();
      await expect(quick.getByRole("button", { name: /^Ink colour: / }).first()).toBeVisible();
      await expect(nib.getByRole("button", { name: /^Pen \d+ px$/ }).first()).toBeVisible();

      const quickBox = await quick.boundingBox();
      const nibBox = await nib.boundingBox();
      expect(quickBox && nibBox).toBeTruthy();
      // Swatches and nib buttons differ in size, so compare centres, within half a swatch height.
      const quickMidY = (quickBox?.y ?? 0) + (quickBox?.height ?? 0) / 2;
      const nibMidY = (nibBox?.y ?? 0) + (nibBox?.height ?? 0) / 2;
      expect(Math.abs(quickMidY - nibMidY)).toBeLessThan((quickBox?.height ?? 0) / 2);

      const more = bar.getByRole("button", { name: "More ink options", exact: true });
      await more.click();
      const menu = app.getByRole("menu", { name: "More ink options", exact: true });
      await expect(menu).toBeVisible();
      for (const item of ["Note or file…", "Link…", "Import…", "Export"]) {
        await expect(menu.getByRole("menuitem", { name: item, exact: true })).toBeVisible();
      }

      await app.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);

      expect(errors).toEqual([]);
    } finally {
      app.off("pageerror", onPageError);
      app.off("console", onConsole);
      const created =(await canvasFiles(app)).filter((path) => !before.includes(path));
      for (const path of created) {
        await app.evaluate((file) => (window as any).weaveforge.trashVaultFile(file), path);
        await expect.poll(async () => (await canvasFiles(app)).includes(path), { timeout: 10_000 }).toBe(false);
      }
    }
  });
});
