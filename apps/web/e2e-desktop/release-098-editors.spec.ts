/**
 * 0.9.8 editors in the running Dev app: the Markdown Visual editing toggle keeps
 * typed text through a reload, and the freeform page's ink bar keeps its tools
 * in one row with a More menu that opens and closes.
 *
 * Selectors (all verified in apps/web/src, worktree wf-098-e2e):
 * - "Visual editing" toggle: IconButton `label="Visual editing"` in components/document-mode-switch.tsx:135,
 *   shown only in Text mode when `onVisual` is passed; the IconButton sets aria-label (components/button.tsx:63).
 *   Text mode button: `NAMES.edit = "Text"` in components/document-mode-switch.tsx:32.
 * - Markdown editor: `.pane-document` (hidden per pane) / `.cm-content` (editor-workspace/ui/pane-view.tsx:332).
 * - "New note" / "New page" buttons: editor-workspace/ui/explorer-panel.tsx:446 and :449.
 * - Name box for a new item: `input.explorer-inline-title` (editor-workspace/ui/explorer-glyphs.tsx:75).
 * - Freeform page bar: the ink bar, toolbar "Ink tools" (features/ink/ui/ink-bar.tsx) inside the tab's toolbar
 *   "Document" in the Editor's top row (`.workspace-toolbar-doc`, workspace-toolbar.tsx), with radiogroup
 *   "Drawing tools", Undo and Redo; the canvas adds its More items through canvas-bar.tsx (canvasMoreSections).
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
      // The choice is kept per workspace, so an earlier run may have left it on.
      if ((await visual.getAttribute("aria-pressed")) === "true") await visual.click();
      await expect(visual).toHaveAttribute("aria-pressed", "false");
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

      // The ink bar sits in the tab's top row, the same one notes and PDFs use, not below the breadcrumb.
      const bar = app.getByRole("toolbar", { name: "Document" }).getByRole("toolbar", { name: "Ink tools", exact: true }).first();
      await expect(bar).toBeVisible({ timeout: 30_000 });
      await expect(app.locator(".workspace-toolbar-doc").getByRole("toolbar", { name: "Ink tools", exact: true }).first()).toBeVisible();

      const barBox = await bar.boundingBox();
      expect(barBox?.height ?? Infinity).toBeLessThan(TOOLBAR_MAX_HEIGHT);

      const tools = bar.getByRole("radiogroup", { name: "Drawing tools" });
      await expect(tools.getByRole("button", { name: "Pen (P)", exact: true })).toBeVisible();
      await expect(bar.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
      await expect(bar.getByRole("button", { name: "Redo", exact: true })).toBeDisabled();
      // Every button shares the bar's middle line, within half a button.
      const off = await bar.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const mid = r.top + r.height / 2;
        return [...el.querySelectorAll("button")]
          .map((b) => b.getBoundingClientRect())
          .filter((b) => b.width > 0)
          .filter((b) => Math.abs(b.top + b.height / 2 - mid) > b.height / 2).length;
      });
      expect(off).toBe(0);

      const more = bar.getByRole("button", { name: "More ink options", exact: true });
      await more.click();
      const menu = app.getByRole("menu", { name: "More ink options", exact: true });
      await expect(menu).toBeVisible();
      for (const item of ["Text card", "Group", "Note or file…", "Link…", "Import…", "Export"]) {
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
