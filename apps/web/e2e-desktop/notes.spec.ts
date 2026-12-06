/** Notes in the running Dev app: typing survives autosave with no reload or conflict copy, and a deleted note stays deleted. */
import { expect, findNoteFile, openInProject, test } from "./dev-app";
import { armGridWatch, takeGridJumps } from "./sweep-checks";

// Selectors, all found in apps/web/src (no test ids exist for these):
// - "New note" button: components/button.tsx:63 sets aria-label from the IconButton label; used at features/editor-workspace/ui/explorer-panel.tsx:429.
// - Name input for a new note: features/editor-workspace/ui/explorer-glyphs.tsx:72-78 (class `explorer-inline-title`); Enter commits via lib/parts.ts isCommitEnter.
// - Explorer rows: features/editor-workspace/ui/explorer-panel.tsx:540 (role="treeitem", data-row-key).
// - Visible note editor: features/editor-workspace/ui/pane-view.tsx:325 (`.pane-document`, hidden when not shown); CodeMirror `.cm-content` (markdown/markdown-editor-extensions.ts:315).
// - Toasts: components/toast-host.tsx:19,23,31 (`.toast-region`, `.toast`, `.toast-message`).
// - Folder-change toast text: features/workspace/ui/folder-change-note.tsx:10 ("... reloaded.").

const TOAST_BAD = /reloaded|changed outside|conflict/i;

/** Waits for the open note's CodeMirror, then returns the visible one. */
function visibleEditor(app: import("@playwright/test").Page) {
  return app.locator(".pane-document:not([hidden]) .cm-content").first();
}

/** Creates a note in the explorer through the "New note" button and the name box. */
async function createNote(app: import("@playwright/test").Page, name: string) {
  // A collapsed explorer hides its New note button.
  const show = app.getByRole("button", { name: "Show explorer", exact: true });
  const create = app.getByRole("button", { name: "New note", exact: true });
  // Wait for the workspace to render one of them, or a check before it renders misses the collapse.
  await show.or(create).first().waitFor({ timeout: 30_000 });
  if (await show.isVisible()) await show.click();
  await create.click();
  const input = app.locator("input.explorer-inline-title");
  await input.fill(name);
  await input.press("Enter");
  await expect(app.getByRole("treeitem").filter({ hasText: name }).first()).toBeVisible({ timeout: 15_000 });
}

test.describe("notes", () => {
  // The editor workspace: its explorer holds the New note button and the name box.
  test.beforeEach(({ app }) => openInProject(app, "/workspace"));

  test("typing with autosave keeps the text, focus, and no reload or conflict copy", async ({ app }) => {
    const name = `e2e-typing-${Date.now()}`;
    await createNote(app, name);

    // Collect every toast that shows up while typing.
    await app.evaluate(() => {
      const seen: string[] = ((window as any).__e2eToasts = []);
      const scan = () => {
        for (const el of document.querySelectorAll(".toast-message")) seen.push(el.textContent ?? "");
      };
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true, characterData: true });
    });

    const editor = visibleEditor(app);
    await editor.click();

    const bursts = [
      "The quick brown fox jumps over the lazy dog while the ",
      "autosave timer runs between each burst of typed words ",
      "so the note is written to disk in the middle of typing ",
      "and the editor must keep every single character in order ",
      "without reloading or making a conflict copy of the file.",
    ];
    const expected = bursts.join("");
    for (const burst of bursts) {
      await app.keyboard.type(burst, { delay: 15 });
      await app.waitForTimeout(1_500);
    }
    // Let the last autosave finish before reading back.
    await app.waitForTimeout(3_000);

    // Focus stays in the editor and the text matches exactly.
    const focusedInEditor = await app.evaluate(() => document.activeElement?.closest(".cm-content") !== null);
    expect(focusedInEditor).toBe(true);
    // Only the focused editor: other panes may show other notes.
    const text = await app.evaluate(() =>
      [...(document.activeElement?.closest(".cm-content")?.querySelectorAll(".cm-line") ?? [])].map((l) => l.textContent ?? "").join("\n"),
    );
    expect(text).toBe(expected);

    // No reload, conflict, or outside-change toast appeared.
    const toasts: string[] = await app.evaluate(() => (window as any).__e2eToasts ?? []);
    expect(toasts.filter((t) => TOAST_BAD.test(t))).toEqual([]);
    // A note nobody shares has no live channel, so no live-sync banner
    // (features/collab/ui/collaborative-markdown-editor.tsx).
    await expect(app.getByText(/Live sync/i)).toHaveCount(0);

    // The note's folder holds no conflict copy next to it.
    const hit = await findNoteFile(app, name);
    const folder = hit === null ? null : hit.slice(0, Math.max(0, hit.lastIndexOf("/")));
    expect(folder, "note file not found in the vault").not.toBeNull();
    const siblings = await app.evaluate(async (dir) => {
      const list = await (window as any).weaveforge.listVaultFiles(dir);
      return list.map((e: { path: string }) => e.path);
    }, folder as string);
    expect(siblings.filter((p: string) => /conflict/i.test(p))).toEqual([]);

    // Trash the note so runs do not pile notes into the Dev workspace (each one slows its first open).
    await app.evaluate((path) => (window as any).weaveforge.trashVaultFile(path), hit as string);
    await expect.poll(() => findNoteFile(app, name), { timeout: 10_000 }).toBeNull();
  });

  // The explorer has no delete action; the note card's "Delete note"
  // (features/vault/ui/vault-screen/note-card.tsx:98) on /notes deletes the file note.
  test("a deleted note stays deleted after reload", async ({ app }) => {
    const name = `e2e-delete-${Date.now()}`;
    await createNote(app, name);
    await openInProject(app, "/notes");
    await app.getByRole("button", { name: `More actions for ${name}`, exact: true }).click();
    await armGridWatch(app, name);
    await app.getByText("Delete note", { exact: true }).click();
    // Deferred delete commits when its toast closes (lib/toast/index.ts removeLater).
    await expect(app.locator(".toast-message").filter({ hasText: name })).toHaveCount(0, { timeout: 20_000 });
    await app.waitForTimeout(2_000);
    // The cards move once, when the note hides; the commit and reload move nothing.
    expect(await takeGridJumps(app, "/notes delete")).toEqual([]);
    await app.reload();
    await app.waitForTimeout(5_000);
    await expect(app.getByText(name, { exact: true }), "deleted note is not listed").toHaveCount(0);
    await openInProject(app, "/workspace");
    await expect(app.getByRole("treeitem").filter({ hasText: name })).toHaveCount(0);
    const stillThere = await app.evaluate(async (stem) => {
      const root = await (window as any).weaveforge.listVaultFiles("");
      return root.some((e: { path: string }) => e.path.includes(stem));
    }, name);
    expect(stillThere).toBe(false);
  });
});
