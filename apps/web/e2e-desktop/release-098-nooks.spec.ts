/**
 * 0.9.8 corners the other specs miss, in the running Dev app: formatting keys, the editor's and the tab's
 * right-click menus, a file changed outside the app showing in its open editor, and a rename rewriting
 * `[[links]]` in other notes.
 *
 * Selectors (all verified in apps/web/src, worktree wf-098-e2e):
 * - Formatting keys: Rust `wf_core::markdown_format` (crates/wf-core/src/markdown_format.rs:200, bold = Mod-b),
 *   bound by components/markdown/markdown-format-commands.ts markdownFormatKeymap.
 * - Editor right-click: components/markdown/markdown-context-menu.ts editorMenuItems (Cut/Copy with a selection,
 *   Paste/Select all/Headings with a caret); the menu is `role="menu" aria-label="Context menu"`
 *   (components/context-menu.tsx, components/menu.tsx:274).
 * - Tab right-click: editor-workspace/ui/pane-view.tsx:251 tabMenuItems; tabs close with `Close <label>`.
 * - Explorer Rename: editor-workspace/ui/explorer-panel.tsx:689, name box `input.explorer-inline-title`.
 * - Rename rewrites links: features/vault/application/rename-updates-links.ts (skips notes open in an editor).
 * - Workspace folder on disk: `weaveforge.vaultRoot()` (lib/desktop/desktop-bridge.ts:171).
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, findNoteFile, openInProject, test } from "./dev-app";
import { formatIssues, watchErrors } from "./sweep-checks";

const TOAST_BAD = /reloaded|changed outside|conflict|still use the old title/i;

function visibleEditor(app: Page) {
  return app.locator(".pane-document:not([hidden]) .cm-content").first();
}

function editorText(app: Page): Promise<string> {
  return app.evaluate(() =>
    [...document.querySelectorAll(".pane-document:not([hidden]) .cm-line")].map((l) => l.textContent ?? "").join("\n"),
  );
}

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
  await expect(visibleEditor(app)).toBeVisible({ timeout: 15_000 });
}

/** The note's file text, by the app's own read. */
function readNote(app: Page, path: string): Promise<string> {
  return app.evaluate(async (p) => ((await (window as any).weaveforge.readVaultFile(p)) as string | null) ?? "", path);
}

/** Collects every toast text from now on, read back with `seenToasts`. */
async function watchToasts(app: Page) {
  await app.evaluate(() => {
    const seen: string[] = ((window as any).__e2eToasts = []);
    new MutationObserver(() => {
      for (const el of document.querySelectorAll(".toast-message")) seen.push(el.textContent ?? "");
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

async function badToasts(app: Page): Promise<string[]> {
  const seen: string[] = await app.evaluate(() => (window as any).__e2eToasts ?? []);
  // "Folder changed: N file(s) reloaded." is the intended note for an outside edit, not a conflict.
  return [...new Set(seen.filter((t) => TOAST_BAD.test(t) && !t.startsWith("Folder changed:")))];
}

/** Trashes each test note so runs do not pile files into the Dev workspace. */
async function trashNotes(app: Page, titles: string[], paths: string[] = []) {
  for (const title of titles) {
    const path = await findNoteFile(app, title);
    if (path) paths.push(path);
  }
  for (const path of new Set(paths)) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path);
}

test.describe("release 0.9.8 nooks", () => {
  test.beforeEach(({ app }) => openInProject(app, "/workspace"));

  test("Ctrl+B bolds the selection, and the editor and tab right-click menus open and close", async ({ app }) => {
    const errors = watchErrors(app);
    const name = `e2e-nooks-fmt-${Date.now()}`;
    try {
      await createNote(app, name);
      const editor = visibleEditor(app);
      await editor.click();
      await app.keyboard.type("bold me", { delay: 10 });
      await app.keyboard.press("Control+a");
      await app.keyboard.press("Control+b");
      await expect.poll(() => editorText(app)).toBe("**bold me**");

      // With a selection the menu leads with the clipboard.
      await app.keyboard.press("Control+a");
      const line = app.locator(".pane-document:not([hidden]) .cm-line").first();
      await line.click({ button: "right" });
      const menu = app.getByRole("menu", { name: "Context menu" });
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /^Copy/ })).toBeVisible();
      await app.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);

      // With only a caret it offers paste and block formats; Headings applies one.
      await app.keyboard.press("End");
      await line.click({ button: "right", position: { x: 2, y: 4 } });
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /^Select all/ })).toBeVisible();
      await app.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);

      // The note's tab has its own menu.
      const tab = app.locator(".pane-tab-slot").filter({ hasText: name }).first();
      await tab.click({ button: "right" });
      await expect(menu).toBeVisible();
      expect(await menu.getByRole("menuitem").count()).toBeGreaterThan(0);
      await app.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);

      await expect.poll(async () => (await findNoteFile(app, name)) ?? "").not.toBe("");
      const path = (await findNoteFile(app, name)) as string;
      await expect.poll(() => readNote(app, path), { timeout: 10_000 }).toContain("**bold me**");
      const issues = errors.take("nooks-fmt");
      expect(issues, formatIssues(issues)).toEqual([]);
    } finally {
      await trashNotes(app, [name]);
    }
  });

  test("a note changed outside the app shows the new text in its open editor, with no conflict", async ({ app }) => {
    const errors = watchErrors(app);
    const name = `e2e-nooks-outside-${Date.now()}`;
    try {
      await createNote(app, name);
      await visibleEditor(app).click();
      await app.keyboard.type("first line", { delay: 10 });
      await expect.poll(async () => (await findNoteFile(app, name)) ?? "", { timeout: 10_000 }).not.toBe("");
      const path = (await findNoteFile(app, name)) as string;
      await expect.poll(() => readNote(app, path), { timeout: 10_000 }).toContain("first line");
      // Let autosave settle so the outside write is the newest one.
      await app.waitForTimeout(3_000);
      await watchToasts(app);

      const root = await app.evaluate(async () => ((await (window as any).weaveforge.vaultRoot()) as { path: string } | null)?.path);
      expect(root, "Dev has a workspace folder").toBeTruthy();
      const file = join(root as string, ...path.split("/"));
      const before = await readFile(file, "utf8");
      await writeFile(file, before.replace("first line", "first line\n\nadded outside"), "utf8");

      await expect.poll(() => editorText(app), { timeout: 20_000 }).toContain("added outside");
      expect(await editorText(app)).toContain("first line");
      await app.waitForTimeout(3_000);
      expect(await badToasts(app)).toEqual([]);
      // The app did not write its older copy back over the outside edit.
      expect(await readFile(file, "utf8")).toContain("added outside");
      const issues = errors.take("nooks-outside");
      expect(issues, formatIssues(issues)).toEqual([]);
    } finally {
      await trashNotes(app, [name]);
    }
  });

  test("renaming a note rewrites [[links]] to it in a closed note", async ({ app }) => {
    const errors = watchErrors(app);
    const stamp = Date.now();
    const target = `e2e-nooks-target-${stamp}`;
    const renamed = `e2e-nooks-moved-${stamp}`;
    const linker = `e2e-nooks-linker-${stamp}`;
    // A rename changes the title but keeps the file name, so findNoteFile cannot find it after.
    let targetPath: string | null = null;
    try {
      await createNote(app, target);
      await expect.poll(async () => (targetPath = await findNoteFile(app, target)) ?? "", { timeout: 10_000 }).not.toBe("");
      await createNote(app, linker);
      await visibleEditor(app).click();
      // insertText skips bracket auto-close, so the file holds exactly this.
      await app.keyboard.insertText(`see [[${target}]] here`);
      await app.keyboard.press("Escape");
      await expect.poll(async () => (await findNoteFile(app, linker)) ?? "", { timeout: 10_000 }).not.toBe("");
      const linkerPath = (await findNoteFile(app, linker)) as string;
      await expect.poll(() => readNote(app, linkerPath), { timeout: 10_000 }).toContain(`[[${target}]]`);

      // An open note is skipped by the rewrite, so close the linker first.
      await app.getByRole("button", { name: `Close ${linker}`, exact: true }).first().click();
      await watchToasts(app);

      const row = app.getByRole("treeitem").filter({ hasText: target }).first();
      await row.hover();
      await row.getByRole("button", { name: "Rename", exact: true }).click();
      const input = app.locator("input.explorer-inline-title");
      await input.fill(renamed);
      await input.press("Enter");
      await expect(app.getByRole("treeitem").filter({ hasText: renamed }).first()).toBeVisible({ timeout: 15_000 });

      const now = async () => readNote(app, (await findNoteFile(app, linker)) ?? linkerPath);
      await expect.poll(now, { timeout: 15_000 }).toContain(`[[${renamed}]]`);
      expect(await now()).not.toContain(`[[${target}]]`);
      expect(await badToasts(app)).toEqual([]);
      const issues = errors.take("nooks-rename");
      expect(issues, formatIssues(issues)).toEqual([]);
    } finally {
      await trashNotes(app, [target, linker], targetPath ? [targetPath] : []);
    }
  });
});
