/**
 * Markdown editor corners: every format key, the right-click submenus, lists, undo, find, `[[` create, visual
 * editing, preview, split, focus, odd text and a long note, each checked in the editor and in the file on disk.
 * Writes only inside the scratch project `e2e-explore-editor`, made on the first test and deleted after the last.
 *
 * Selectors:
 * - Format keys and labels: crates/wf-core/src/markdown_format.rs ACTIONS (bound by markdown-format-commands.ts).
 * - Right-click menu: components/markdown/markdown-context-menu.ts (Headings, Lists, Clean up text submenus).
 * - Clean-up labels: components/markdown/markdown-paste-cleanup.ts cleanupCommands.
 * - Mode switch (Visual editing): components/document-mode-switch.tsx. Toolbar Preview: a read pane (pane_tree.rs toggle_preview).
 * - Split right / Focus / Exit focus: editor-workspace/ui/workspace-toolbar.tsx, workspace-screen.tsx; panes `.pane-half`.
 * - `[[` create row: components/markdown/markdown-editor-extensions.ts (`Create note "<title>"`).
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import {
  currentProject,
  deleteProject,
  expect,
  findNoteFile,
  openProject,
  openRoute,
  test,
} from "./dev-app";
import { createProject, devPage, newNote, showExplorer } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-editor";

function visibleEditor(app: Page) {
  return app.locator(".pane-document:not([hidden]) .cm-content").first();
}

function editorText(app: Page): Promise<string> {
  return app.evaluate(() =>
    [...document.querySelectorAll(".pane-document:not([hidden]) .cm-line")]
      .map((l) => {
        // The empty-note placeholder is a widget inside the first line, not text.
        const line = l.cloneNode(true) as Element;
        line.querySelectorAll(".cm-placeholder").forEach((w) => w.remove());
        return line.textContent ?? "";
      })
      .join("\n"),
  );
}

/** The note's file text, by the app's own read. */
function readNote(app: Page, path: string): Promise<string> {
  return app.evaluate(async (p) => ((await (window as any).weaveforge.readVaultFile(p)) as string | null) ?? "", path);
}

/** The note body: the file without its frontmatter block. */
function body(file: string): string {
  return file.replace(/^---\n[\s\S]*?\n---\n?/, "");
}

/** Creates a note from the explorer and waits for its editor. */
async function createNote(app: Page, name: string): Promise<void> {
  await showExplorer(app);
  await newNote(app, name);
  await expect(visibleEditor(app)).toBeVisible({ timeout: 15_000 });
  await visibleEditor(app).click();
}

/** The note's path once its file exists. */
async function notePath(app: Page, name: string): Promise<string> {
  await expect.poll(async () => (await findNoteFile(app, name)) ?? "", { timeout: 15_000 }).not.toBe("");
  return (await findNoteFile(app, name)) as string;
}

/** Replaces the whole note with `text` (insertText skips bracket auto-close) and leaves it all selected. */
async function setText(app: Page, text: string): Promise<void> {
  await visibleEditor(app).click();
  await app.keyboard.press("Control+a");
  await app.keyboard.press("Delete");
  if (text) await app.keyboard.insertText(text);
}

/** Replaces the whole note with `text` as a Ctrl+V paste would. insertText of thousands of lines goes through
 *  WebView2's own contenteditable editing, which is quadratic (76 s for 5000 lines); a paste is what users do. */
async function pasteText(app: Page, text: string): Promise<void> {
  await visibleEditor(app).click();
  await app.keyboard.press("Control+a");
  await visibleEditor(app).evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

function contextMenu(app: Page) {
  return app.getByRole("menu", { name: "Context menu" });
}

/** Right-clicks the first editor line, opens `submenu` and picks `item` from it. */
async function pickFromSubmenu(app: Page, submenu: string, item: string): Promise<void> {
  await app.locator(".pane-document:not([hidden]) .cm-line").first().click({ button: "right", position: { x: 2, y: 4 } });
  await expect(contextMenu(app)).toBeVisible();
  await app.getByRole("menuitem", { name: new RegExp(`^${submenu}`) }).first().click();
  await app.getByRole("menuitem", { name: new RegExp(`^${item}`) }).first().click();
  await expect(contextMenu(app)).toHaveCount(0);
}

test.describe("markdown editor", () => {
  let startProject: string | null = null;
  let note = "";

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current !== SCRATCH) {
      startProject ??= current;
      await deleteProject(app, SCRATCH);
      await createProject(app, SCRATCH);
    }
    await openRoute(app, "/workspace");
    note = `Ed ${test.info().title.slice(0, 24).replace(/[^\w ]/g, "")} ${Date.now() % 100000}`;
    await createNote(app, note);
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  test("inline format keys wrap the selection and a second press unwraps it", async ({ app }) => {
    const errors = watchErrors(app);
    const keys: [string, string][] = [
      ["Control+b", "**word**"],
      ["Control+i", "*word*"],
      ["Control+u", "<u>word</u>"],
      ["Alt+Shift+Digit5", "~~word~~"],
      ["Control+Shift+Backquote", "`word`"],
      ["Control+Period", "<sup>word</sup>"],
      ["Control+Comma", "<sub>word</sub>"],
    ];
    for (const [key, wrapped] of keys) {
      await setText(app, "word");
      await app.keyboard.press("Control+a");
      await app.keyboard.press(key);
      await expect.soft.poll(() => editorText(app), { message: `${key} wraps`, timeout: 3_000 }).toBe(wrapped);
      await app.keyboard.press("Control+a");
      await app.keyboard.press(key);
      await expect.soft.poll(() => editorText(app), { message: `${key} unwraps`, timeout: 3_000 }).toBe("word");
    }
    await setText(app, "word");
    await app.keyboard.press("Control+a");
    await app.keyboard.press("Control+b");
    const path = await notePath(app, note);
    await expect.poll(async () => body(await readNote(app, path)).trim(), { timeout: 10_000 }).toBe("**word**");
    const issues = errors.take("editor-inline");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("bold on bold-italic leaves italic", async ({ app }) => {
    await setText(app, "***x***");
    await app.keyboard.press("Control+a");
    await app.keyboard.press("Control+b");
    await expect.poll(() => editorText(app)).toBe("*x*");
  });

  test("Clear formatting strips inline marks from the selection", async ({ app }) => {
    await setText(app, "**a** *b* ~~c~~");
    await app.keyboard.press("Control+a");
    await app.keyboard.press("Control+Backslash");
    await expect.poll(() => editorText(app)).toBe("a b c");
  });

  test("block keys set headings, lists and quote on the caret line", async ({ app }) => {
    const errors = watchErrors(app);
    const keys: [string, string][] = [
      ["Control+Alt+Digit1", "# word"],
      ["Control+Alt+Digit2", "## word"],
      ["Control+Alt+Digit3", "### word"],
      ["Control+Alt+Digit4", "#### word"],
      ["Control+Alt+Digit5", "##### word"],
      ["Control+Alt+Digit6", "###### word"],
      ["Control+Shift+Digit7", "1. word"],
      ["Control+Shift+Digit8", "- word"],
      ["Control+Shift+Digit9", "- [ ] word"],
      ["Control+Shift+Period", "> word"],
    ];
    for (const [key, result] of keys) {
      await setText(app, "word");
      await app.keyboard.press("End");
      await app.keyboard.press(key);
      await expect.soft.poll(() => editorText(app), { message: key, timeout: 3_000 }).toBe(result);
    }
    // Normal text undoes a heading.
    await setText(app, "## word");
    await app.keyboard.press("End");
    await app.keyboard.press("Control+Alt+Digit0");
    await expect.soft.poll(() => editorText(app), { message: "normal", timeout: 3_000 }).toBe("word");
    const issues = errors.take("editor-blocks");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Ctrl+K on a selection makes a link", async ({ app }) => {
    await setText(app, "site");
    await app.keyboard.press("Control+a");
    await app.keyboard.press("Control+k");
    await expect.poll(() => editorText(app)).toMatch(/^\[site\]\(.*\)$/);
  });

  test("right-click Headings and Lists submenus apply their format", async ({ app }) => {
    const errors = watchErrors(app);
    await setText(app, "word");
    await app.keyboard.press("End");
    await pickFromSubmenu(app, "Headings", "Heading 2");
    await expect.poll(() => editorText(app)).toBe("## word");
    await setText(app, "word");
    await app.keyboard.press("End");
    await pickFromSubmenu(app, "Lists", "Bulleted list");
    await expect.poll(() => editorText(app)).toBe("- word");
    await setText(app, "word");
    await app.keyboard.press("End");
    await pickFromSubmenu(app, "Lists", "Checklist");
    await expect.poll(() => editorText(app)).toBe("- [ ] word");
    const issues = errors.take("editor-submenus");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("right-click Clean up text moves commas inside quotes", async ({ app }) => {
    await setText(app, 'say "hi", then');
    await app.keyboard.press("Control+a");
    await pickFromSubmenu(app, "Clean up text", "Move commas inside quotes");
    await expect.poll(() => editorText(app)).toBe('say "hi," then');
  });

  test("right-click with a selection: Cut removes it and Paste puts it back", async ({ app }) => {
    await setText(app, "cut me");
    await app.keyboard.press("Control+a");
    await app.locator(".pane-document:not([hidden]) .cm-line").first().click({ button: "right" });
    await app.getByRole("menuitem", { name: /^Cut/ }).click();
    await expect.poll(() => editorText(app)).toBe("");
    await app.locator(".pane-document:not([hidden]) .cm-line").first().click({ button: "right", position: { x: 2, y: 4 } });
    await app.getByRole("menuitem", { name: /^Paste/ }).first().click();
    await expect.poll(() => editorText(app)).toBe("cut me");
  });

  test("Enter continues bullet and numbered lists, Enter on an empty item ends the list", async ({ app }) => {
    await setText(app, "- one");
    await app.keyboard.press("End");
    await app.keyboard.press("Enter");
    await app.keyboard.type("two");
    await expect.poll(() => editorText(app)).toBe("- one\n- two");
    await app.keyboard.press("Enter");
    await app.keyboard.press("Enter");
    await app.keyboard.type("after");
    await expect.poll(async () => (await editorText(app)).split("\n").pop()).toBe("after");

    await setText(app, "1. a");
    await app.keyboard.press("End");
    await app.keyboard.press("Enter");
    await app.keyboard.type("b");
    await expect.poll(() => editorText(app)).toBe("1. a\n2. b");
  });

  test("Tab indents a list item and Shift+Tab brings it back", async ({ app }) => {
    await setText(app, "- one\n- two");
    await app.keyboard.press("End");
    await app.keyboard.press("Tab");
    await expect.poll(async () => (await editorText(app)).split("\n")[1]).toMatch(/^\s+- two$/);
    await app.keyboard.press("Shift+Tab");
    await expect.poll(() => editorText(app)).toBe("- one\n- two");
    // Focus stays in the editor: Tab never moves it to the next control.
    expect(await app.evaluate(() => Boolean(document.activeElement?.closest(".cm-editor")))).toBe(true);
  });

  test("undo and redo walk typing back and forward, and the file follows", async ({ app }) => {
    await app.keyboard.type("first", { delay: 10 });
    await app.waitForTimeout(800);
    await app.keyboard.type(" second", { delay: 10 });
    await app.keyboard.press("Control+z");
    await expect.poll(() => editorText(app)).not.toContain("second");
    expect(await editorText(app)).toContain("first");
    await app.keyboard.press("Control+y");
    await expect.poll(() => editorText(app)).toBe("first second");
    await app.keyboard.press("Control+z");
    await app.keyboard.press("Control+Shift+Z");
    await expect.poll(() => editorText(app)).toBe("first second");
    // Caps Lock on: the same chord reports a lowercase z, which must still redo.
    await app.keyboard.press("Control+z");
    await app.keyboard.press("Control+Shift+z");
    await expect.poll(() => editorText(app)).toBe("first second");
    const path = await notePath(app, note);
    await expect.poll(async () => body(await readNote(app, path)).trim(), { timeout: 10_000 }).toBe("first second");
  });

  test("Ctrl+F opens the in-note find, Enter selects the match and Escape closes it", async ({ app }) => {
    await setText(app, "alpha beta gamma beta");
    await app.keyboard.press("Control+Home");
    await app.keyboard.press("Control+f");
    const panel = app.locator(".pane-document:not([hidden]) .cm-search");
    await expect(panel).toBeVisible();
    const field = panel.locator("input[name=search]");
    await expect(field).toBeFocused();
    // Typed, not fill(): the panel takes its query on keyup or change, and fill() fires only input.
    await field.pressSequentially("beta");
    await field.press("Enter");
    // Focus stays in the search field, so read the editor's selected match, not the window selection.
    await expect(app.locator(".pane-document:not([hidden]) .cm-searchMatch-selected")).toHaveText("beta");
    await field.press("Escape");
    await expect(panel).toHaveCount(0);
    // Find never edits the note.
    expect(await editorText(app)).toBe("alpha beta gamma beta");
  });

  test("[[ offers Create note for an unknown title, which writes the link and the new note", async ({ app }) => {
    const errors = watchErrors(app);
    const target = `Link target ${Date.now() % 100000}`;
    await app.keyboard.type(`see [[${target}`, { delay: 15 });
    const create = app.locator(".cm-tooltip-autocomplete li").filter({ hasText: `Create note "${target}"` });
    await expect(create).toBeVisible({ timeout: 5_000 });
    await create.click();
    await expect.poll(async () => (await findNoteFile(app, target)) ?? "", { timeout: 15_000 }).not.toBe("");
    const path = await notePath(app, note);
    await expect.poll(async () => body(await readNote(app, path)), { timeout: 10_000 }).toContain(`see [[${target}]]`);
    // Only one closing pair: the auto-closed brackets were consumed, not doubled.
    expect(body(await readNote(app, path))).not.toContain("]]]]");
    const issues = errors.take("editor-create-link");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Visual editing on and off leaves the file byte for byte", async ({ app }) => {
    const errors = watchErrors(app);
    const text = "# Title\n\n**bold** *it* `code` [[Other]]\n\n- [ ] task\n- item\n\n> quote\n\n| a | b |\n| - | - |\n| 1 | 2 |\n";
    await setText(app, text);
    const path = await notePath(app, note);
    await expect.poll(async () => body(await readNote(app, path)), { timeout: 10_000 }).toBe(text);
    await app.waitForTimeout(1_500);
    const before = await readNote(app, path);
    const visual = app.getByRole("button", { name: "Visual editing", exact: true }).first();
    await visual.click();
    await expect(visual).toHaveAttribute("aria-pressed", "true");
    await app.waitForTimeout(1_500);
    await visual.click();
    await expect(visual).toHaveAttribute("aria-pressed", "false");
    await app.waitForTimeout(2_000);
    expect(await readNote(app, path)).toBe(before);
    expect(await editorText(app)).toBe(text);
    const issues = errors.take("editor-visual");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Preview opens the rendered note in a pane beside it and closes it again", async ({ app }) => {
    const errors = watchErrors(app);
    await setText(app, "# Shown heading\n\nbody text");
    // The toolbar's Preview splits off a read pane (pane_tree.rs toggle_preview); the editor shows `# Shown heading` as text.
    const rendered = app.locator(".pane-document:not([hidden])").getByRole("heading", { name: "Shown heading" });
    const panes = app.locator(".pane-document:not([hidden])");
    const before = await panes.count();
    await expect(rendered).toHaveCount(0);
    // The pane's toolbar sits beside .pane-document, not inside it (workspace-toolbar.tsx).
    const button = app.getByRole("toolbar", { name: "Document" }).getByRole("button", { name: "Preview", exact: true }).first();
    await button.click();
    await expect(rendered).toBeVisible();
    await expect(panes).toHaveCount(before + 1);
    // Typing in the note shows in the preview without a save.
    await visibleEditor(app).click();
    await app.keyboard.press("Control+End");
    await app.keyboard.type(" more");
    await expect(app.locator(".pane-document:not([hidden]) p", { hasText: "body text more" })).toBeVisible();
    await button.click();
    await expect(rendered).toHaveCount(0);
    await expect(panes).toHaveCount(before);
    const issues = errors.take("editor-preview");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Split right opens a second pane, and an edit in one shows in the other", async ({ app }) => {
    await setText(app, "shared");
    await app.getByRole("button", { name: "Split right", exact: true }).first().click();
    await expect(app.locator(".pane-half")).toHaveCount(2);
    const editors = app.locator(".pane-document:not([hidden]) .cm-content");
    await expect(editors).toHaveCount(2);
    await editors.nth(1).click();
    await app.keyboard.press("Control+End");
    await app.keyboard.type(" more");
    await expect.poll(async () => editors.nth(0).innerText()).toContain("shared more");
    // Close the second pane's tab so the next test starts with one pane.
    await app.locator(".pane-half").nth(1).getByRole("button", { name: `Close ${note}`, exact: true }).first().click();
    await expect(app.locator(".pane-half")).toHaveCount(0);
  });

  test("Focus hides the explorer and Exit focus brings it back", async ({ app }) => {
    await expect(app.getByRole("tree")).toBeVisible();
    await app.getByRole("button", { name: "Focus", exact: true }).first().click();
    await expect(app.getByRole("tree")).toBeHidden();
    await expect(visibleEditor(app)).toBeVisible();
    await app.getByRole("button", { name: "Exit focus", exact: true }).click();
    await expect(app.getByRole("tree")).toBeVisible();
  });

  test("unicode, emoji, RTL and zero-width text survive a reload exactly", async ({ app }) => {
    const errors = watchErrors(app);
    const text = "héllo wörld\n😀 👩‍👩‍👧 🇳🇱\nשלום עולם\n中文 日本語\nzero​width\ttab";
    await setText(app, text);
    const path = await notePath(app, note);
    await expect.poll(async () => body(await readNote(app, path)), { timeout: 10_000 }).toBe(text);
    await app.reload();
    await app.getByRole("treeitem").filter({ hasText: note }).first().click();
    await expect.poll(() => editorText(app), { timeout: 15_000 }).toBe(text);
    const issues = errors.take("editor-unicode");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("a 5000-line note saves, scrolls to its end and still takes typing", async ({ app }) => {
    const errors = watchErrors(app);
    const text = Array.from({ length: 5000 }, (_, i) => `line ${i + 1} ${"x".repeat(i % 40)}`).join("\n");
    await pasteText(app, text);
    const path = await notePath(app, note);
    await expect.poll(async () => body(await readNote(app, path)).includes("line 5000"), { timeout: 20_000 }).toBe(true);
    await app.keyboard.press("Control+End");
    const started = Date.now();
    await app.keyboard.type(" tail");
    await expect(app.locator(".pane-document:not([hidden]) .cm-line").filter({ hasText: "line 5000" })).toBeVisible();
    expect(Date.now() - started, "typing at the end of a long note").toBeLessThan(3_000);
    await expect.poll(async () => body(await readNote(app, path)).endsWith(" tail"), { timeout: 15_000 }).toBe(true);
    const issues = errors.take("editor-long");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("an empty note stays empty on disk and pressing Backspace in it does nothing", async ({ app }) => {
    await app.keyboard.press("Backspace");
    await app.keyboard.press("Delete");
    expect(await editorText(app)).toBe("");
    await app.keyboard.type("x");
    await app.keyboard.press("Backspace");
    const path = await notePath(app, note);
    await app.waitForTimeout(2_000);
    expect(body(await readNote(app, path)).trim()).toBe("");
  });
});
