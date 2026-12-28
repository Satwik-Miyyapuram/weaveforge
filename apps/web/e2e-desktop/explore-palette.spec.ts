/**
 * The Jump to palette, which no other desktop spec opens: the three chords from several screens, Escape, the arrow
 * and Ctrl+J/K/N/P moves held at both ends, Enter on "Go to …", a fruitless search's "Create note" row and the recent
 * search it leaves (chip refills, close button removes), the sort chips, Shift+Space preview with Escape closing the
 * preview before the palette, the "Keyboard shortcuts" command and the theme command flipped and flipped back.
 * "Documentation" (opens the browser) and "New project" are left alone.
 * Writes only inside the scratch project `e2e-explore-palette`, made on the first test and deleted after the last.
 *
 * Selectors:
 * - components/jump-to-palette.tsx: dialog "Jump to", input "Search" (placeholder "Run a command…" in commands
 *   mode), listbox `.jump-to-list` with role=option rows (aria-selected), group "Sort results", list
 *   "Recent searches" with `Remove “q” from recent searches`, aside "Preview".
 * - components/jump-to-create-row.tsx: `Create note “q”`.
 * - crates/wf-core/src/palette_groups.rs: Ctrl+K and Ctrl+Shift+F search, Ctrl+Shift+P commands.
 * - features/editor-workspace/ui/shortcuts-dialog.tsx: dialog "Keyboard shortcuts".
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { currentProject, deleteProject, expect, findNoteFile, openProject, openRoute, test } from "./dev-app";
import { createProject, devPage, newNote, showExplorer } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-palette";
const NOTES = ["Palette apple quince", "Palette apple two", "Palette apple three"];
// The keyword search answers on any shared word, so a query that must hit one note, or none, shares no word with the rest.
const ONLY_FIRST = "quince";

const palette = (app: Page) => app.getByRole("dialog", { name: "Jump to" });
const input = (app: Page) => palette(app).getByRole("textbox", { name: "Search" });
const options = (app: Page) => palette(app).getByRole("option");

/** Index of the row marked aria-selected, or -1. */
async function selected(app: Page): Promise<number> {
  const flags = await options(app).evaluateAll((rows) => rows.map((r) => r.getAttribute("aria-selected")));
  return flags.indexOf("true");
}

async function openPalette(app: Page, chord = "Control+k"): Promise<void> {
  // Wait for the app shell (and AfterIdle's chord listener) to leave the Loading screen.
  await expect(app.locator(".layout.has-nav")).toBeVisible({ timeout: 30_000 });
  // Activate the WebView2 page so synthetic CDP key events reach `window`, and blur
  // any focused editor (CodeMirror binds Ctrl+K to insertLink). Avoid clicking
  // `(2, 2)`, which lands on DesktopTitleBar (`onMouseDown(e.preventDefault())`).
  await app.bringToFront();
  await app.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await app.keyboard.press(chord);
  await expect(input(app)).toBeFocused({ timeout: 10_000 });
}

async function closePalette(app: Page): Promise<void> {
  for (let i = 0; i < 3 && (await palette(app).count()); i++) await app.keyboard.press("Escape");
  await expect(palette(app)).toHaveCount(0);
}

test.describe("Jump to palette explorer", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current !== SCRATCH) {
      startProject ??= current;
      await deleteProject(app, SCRATCH);
      await createProject(app, SCRATCH);
      await openRoute(app, "/workspace");
      await showExplorer(app);
      for (const name of NOTES) await newNote(app, name);
    }
    await openRoute(app, "/workspace");
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  test("Ctrl+K, Ctrl+Shift+F and Ctrl+Shift+P open it from several screens, and Escape closes it", async ({ app }) => {
    const errors = watchErrors(app);
    for (const route of ["/workspace", "/papers", "/plan", "/settings"]) {
      await openRoute(app, route);
      await openPalette(app);
      await expect(input(app), `${route}: search mode`).toHaveAttribute("placeholder", "Jump to paper, note, or section…");
      await expect(input(app)).toHaveValue("");
      await closePalette(app);
    }
    await openPalette(app, "Control+Shift+F");
    await expect(input(app)).toHaveAttribute("placeholder", "Jump to paper, note, or section…");
    await closePalette(app);
    await openPalette(app, "Control+Shift+P");
    await expect(input(app), "commands mode").toHaveAttribute("placeholder", "Run a command…");
    await expect(options(app).first()).toBeVisible();
    await input(app).fill("abc");
    await closePalette(app);
    await openPalette(app);
    await expect(input(app), "reopened empty").toHaveValue("");
    await closePalette(app);
    const issues = errors.take("palette-open");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("arrows and Ctrl+J/K/N/P move the selection and stop at both ends", async ({ app }) => {
    await openPalette(app, "Control+Shift+P");
    const total = await options(app).count();
    expect(total, "commands listed").toBeGreaterThan(3);
    await expect.poll(() => selected(app)).toBe(0);
    await app.keyboard.press("ArrowUp");
    await expect.poll(() => selected(app), { message: "Up at the top stays" }).toBe(0);
    await app.keyboard.press("ArrowDown");
    await expect.poll(() => selected(app)).toBe(1);
    await app.keyboard.press("Control+j");
    await expect.poll(() => selected(app)).toBe(2);
    await app.keyboard.press("Control+k");
    await expect.poll(() => selected(app)).toBe(1);
    await app.keyboard.press("Control+n");
    await expect.poll(() => selected(app)).toBe(2);
    await app.keyboard.press("Control+p");
    await expect.poll(() => selected(app)).toBe(1);
    await expect(palette(app), "Ctrl+K inside does not close or reopen").toBeVisible();
    await expect(input(app), "Ctrl+J/K type nothing").toHaveValue("");
    // Recount: the list can grow after the first paint (recent items load async).
    const rows = await options(app).count();
    for (let i = 0; i < rows + 3; i++) await app.keyboard.press("ArrowDown");
    await expect.poll(() => selected(app), { message: "Down at the bottom stays" }).toBe(rows - 1);
    await input(app).fill("j");
    await expect(input(app), "plain j types").toHaveValue("j");
    await closePalette(app);
  });

  test("Enter on a filtered \"Go to\" command navigates there", async ({ app }) => {
    await openPalette(app, "Control+Shift+P");
    await input(app).fill("Go to Plan");
    await expect(options(app).first()).toContainText("Go to Plan");
    await app.keyboard.press("Enter");
    await expect(palette(app)).toHaveCount(0);
    await expect(app).toHaveURL(/\/plan/);

    await openPalette(app, "Control+Shift+P");
    await input(app).fill("zqxjv no such command");
    await expect(options(app), "no command matches").toHaveCount(0);
    await app.keyboard.press("Enter");
    await expect(palette(app), "Enter with no rows does nothing").toBeVisible();
    await expect(palette(app).getByText(/^Create note/), "commands mode offers no create row").toHaveCount(0);
    await closePalette(app);
  });

  test("a fruitless search offers Create note; the note lands in the project and the query becomes a recent search", async ({ app }) => {
    const errors = watchErrors(app);
    const title = `Zyxw ${Date.now()}`;
    await openPalette(app);
    await input(app).fill("   ");
    await expect(palette(app).getByText(/^Create note/), "blank query offers nothing").toHaveCount(0);
    await input(app).fill(title);
    const create = palette(app).getByRole("button", { name: `Create note “${title}”` });
    await expect(create).toBeVisible({ timeout: 10_000 });
    let path: string | null = null;
    try {
      await create.click();
      await expect(palette(app)).toHaveCount(0);
      await expect(app).toHaveURL(/\/notes\/?\?page=/);
      await expect.poll(() => findNoteFile(app, title), { timeout: 15_000 }).not.toBeNull();
      path = await findNoteFile(app, title);
      expect(path!.startsWith(`${SCRATCH}/`), `made inside the project: ${path}`).toBe(true);

      await openPalette(app);
      const recent = palette(app).getByRole("list", { name: "Recent searches" });
      await expect(recent.getByText(title, { exact: true })).toBeVisible();
      await recent.getByText(title, { exact: true }).click();
      await expect(input(app), "chip refills the box").toHaveValue(title);
      await input(app).fill("");
      await recent.getByRole("button", { name: `Remove “${title}” from recent searches` }).click();
      await expect(recent.getByText(title, { exact: true }), "removed").toHaveCount(0);
      await closePalette(app);
      await openPalette(app);
      await expect(palette(app).getByText(title, { exact: true }), "still gone on reopen").toHaveCount(0);
      await closePalette(app);
    } finally {
      path ??= await findNoteFile(app, title);
      if (path) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path);
    }
    const issues = errors.take("palette-create");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("sort chips show for several hits and each can be pressed", async ({ app }) => {
    await openPalette(app);
    await input(app).fill("Palette apple");
    const sort = palette(app).getByRole("group", { name: "Sort results" });
    await expect(sort).toBeVisible({ timeout: 15_000 });
    for (const name of ["Newest", "A–Z", "Best match"]) {
      await sort.getByRole("button", { name, exact: true }).click();
      await expect(sort.getByRole("button", { name, exact: true }), `${name} pressed`).toHaveAttribute("aria-pressed", "true");
      await expect.poll(() => selected(app), { message: `${name} resets the selection` }).toBe(0);
    }
    await sort.getByRole("button", { name: "A–Z", exact: true }).click();
    const labels = (await options(app).allInnerTexts()).filter((t) => t.startsWith("Palette apple")).map((t) => t.split("\n")[0]!);
    expect(labels, "A–Z orders the notes").toEqual([...labels].sort((a, b) => a.localeCompare(b)));
    await input(app).fill(ONLY_FIRST);
    await expect(sort, "one hit hides the chips").toHaveCount(0);
    await closePalette(app);
  });

  test("Shift+Space opens the preview; Escape closes the preview first, then the palette", async ({ app }) => {
    await openPalette(app);
    await input(app).fill("Palette apple");
    await expect(options(app).first()).toBeVisible({ timeout: 15_000 });
    const preview = palette(app).getByRole("complementary", { name: "Preview" });
    await app.keyboard.press("Shift+Space");
    await expect(preview).toBeVisible();
    await expect(input(app), "Shift+Space types no space").toHaveValue("Palette apple");
    await app.keyboard.press("Shift+Space");
    await expect(preview, "Shift+Space again closes it").toHaveCount(0);
    await app.keyboard.press("Shift+Space");
    await expect(preview).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(preview, "first Escape closes the preview").toHaveCount(0);
    await expect(palette(app), "palette stays").toBeVisible();
    await app.keyboard.press("Escape");
    await expect(palette(app), "second Escape closes the palette").toHaveCount(0);
  });

  test("the Keyboard shortcuts command opens its dialog, and the theme command flips and flips back", async ({ app }) => {
    const errors = watchErrors(app);
    await openPalette(app, "Control+Shift+P");
    await input(app).fill("Keyboard shortcuts");
    await app.keyboard.press("Enter");
    const shortcuts = app.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await expect(palette(app)).toHaveCount(0);
    await app.keyboard.press("Escape");
    await expect(shortcuts).toHaveCount(0);

    const themeRow = () => options(app).filter({ hasText: /^Switch to (light|dark) theme/ }).first();
    await openPalette(app, "Control+Shift+P");
    await input(app).fill("Switch to");
    const before = ((await themeRow().innerText()).match(/Switch to (light|dark) theme/) ?? [])[0]!;
    await themeRow().click();
    try {
      await openPalette(app, "Control+Shift+P");
      await input(app).fill("Switch to");
      await expect(themeRow(), "label flips after the switch").not.toContainText(before);
    } finally {
      if (!(await palette(app).count())) {
        await openPalette(app, "Control+Shift+P");
        await input(app).fill("Switch to");
      }
      if (!(await themeRow().innerText()).includes(before)) await themeRow().click();
      else await closePalette(app);
    }
    await openPalette(app, "Control+Shift+P");
    await input(app).fill("Switch to");
    await expect(themeRow(), "theme put back").toContainText(before);
    await closePalette(app);
    const issues = errors.take("palette-commands");
    expect(issues, formatIssues(issues)).toEqual([]);
  });
});
