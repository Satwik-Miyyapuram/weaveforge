/**
 * Explorer tree, drag and drop, rename edge cases, note delete undo and the projects screen.
 * Writes only inside the scratch project `e2e-explore-tree`, which is created before each test and deleted after it.
 *
 * Selectors:
 * - Explorer rows: explorer-panel.tsx (role="treeitem"); rename box: explorer-glyphs.tsx (`input.explorer-inline-title`).
 * - Row context menu: explorer-panel.tsx rowMenu (role="menu", name "Context menu").
 * - Projects screen: projects-screen.tsx (New project, Create project, More actions for <name>).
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
  openProjectsScreen,
  openRoute,
  test,
  waitForProject,
} from "./dev-app";
import { createProject, newNote, showExplorer } from "./scratch";
import { watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-tree";

/** Every non-dot path in the vault, down to depth 5, as the vault reports it. */
function vaultPaths(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const wf = (window as any).weaveforge;
    const out: string[] = [];
    let level = [""];
    for (let depth = 0; depth < 5 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          if (e.path.split("/").pop()?.startsWith(".")) continue;
          out.push(e.path);
          if (e.kind === "dir") next.push(e.path);
        }
      }
      level = next;
    }
    return out;
  });
}

/** Creates a folder from the explorer header. */
async function newFolder(app: Page, name: string): Promise<void> {
  await app.getByRole("button", { name: "New folder", exact: true }).click();
  const input = app.locator("input.explorer-inline-title");
  await input.fill(name);
  await input.press("Enter");
  await expect(app.getByRole("treeitem").filter({ hasText: name }).first()).toBeVisible({ timeout: 15_000 });
}

function row(app: Page, name: string) {
  return app.getByRole("treeitem").filter({ hasText: name }).first();
}

/**
 * Drags one row onto another with HTML5 drag events sharing one DataTransfer. Playwright's dragTo does not
 * start a native drag in the WebView over CDP, so the rows' dragstart/dragover/drop handlers never ran.
 */
async function dragRow(app: Page, from: string, to: string): Promise<void> {
  const source = await row(app, from).elementHandle();
  const target = await row(app, to).elementHandle();
  await app.evaluate(
    ([source, target]) => {
      const dataTransfer = new DataTransfer();
      const fire = (el: Element, type: string) =>
        el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      fire(source!, "dragstart");
      fire(target!, "dragenter");
      fire(target!, "dragover");
      fire(target!, "drop");
      fire(source!, "dragend");
    },
    [source, target] as const,
  );
}

/**
 * Deletes a note from its card's menu on /notes (the explorer has no delete) and leaves the Undo toast open.
 * Returns the toast; the delete commits when it closes (lib/toast removeLater, rule D-07).
 */
async function deleteFromNotesScreen(app: Page, name: string) {
  await openRoute(app, "/notes");
  await app.getByRole("button", { name: `More actions for ${name}`, exact: true }).click();
  await app.getByText("Delete note", { exact: true }).click();
  return app.locator(".toast").filter({ hasText: name });
}

/** Context menu of an explorer row, opened with a real right click. */
async function rowMenu(app: Page, name: string) {
  await row(app, name).click({ button: "right" });
  return app.getByRole("menu", { name: "Context menu" });
}

test.describe("explorer tree", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    startProject ??= await currentProject(app);
    await openRoute(app, "/dashboard");
    await openProjectsScreen(app);
    await deleteProject(app, SCRATCH);
    await createProject(app, SCRATCH);
    await openRoute(app, "/workspace");
    await showExplorer(app);
  });

  test.afterEach(async ({ app }) => {
    await openProjectsScreen(app);
    await deleteProject(app, SCRATCH);
    if (startProject && (await currentProject(app)) !== startProject) await openProject(app, startProject);
  });

  test("new note from the header lands in notes/ on disk and in the tree", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Alpha tree");
    const path = await findNoteFile(app, "Alpha tree");
    expect(path, "note file on disk").not.toBeNull();
    expect(path).toMatch(/\/notes\/[^/]+\.note\.md$/);
    expect(errors.take("new note")).toEqual([]);
  });

  test("F2 rename: Escape cancels and the file keeps its name", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Keep me");
    await row(app, "Keep me").click();
    await row(app, "Keep me").press("F2");
    const input = app.locator("input.explorer-inline-title");
    await input.fill("Renamed away");
    await input.press("Escape");
    await expect(input).toHaveCount(0, { timeout: 5_000 });
    await expect(row(app, "Keep me")).toBeVisible();
    await expect(row(app, "Renamed away")).toHaveCount(0);
    expect(await findNoteFile(app, "Keep me")).not.toBeNull();
    expect(errors.take("escape rename")).toEqual([]);
  });

  test("F2 rename: an empty name keeps the old name", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Not blank");
    await row(app, "Not blank").click();
    await row(app, "Not blank").press("F2");
    const input = app.locator("input.explorer-inline-title");
    await input.fill("   ");
    await input.press("Enter");
    await expect(app.locator("input.explorer-inline-title")).toHaveCount(0, { timeout: 5_000 });
    await expect(row(app, "Not blank")).toBeVisible();
    expect(await findNoteFile(app, "Not blank")).not.toBeNull();
    expect(errors.take("blank rename")).toEqual([]);
  });

  test("F2 rename: a slash in the name never creates a folder outside the note's place", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Slash test");
    await row(app, "Slash test").click();
    await row(app, "Slash test").press("F2");
    const input = app.locator("input.explorer-inline-title");
    await input.fill("sub/evil");
    await input.press("Enter");
    await expect(app.locator("input.explorer-inline-title")).toHaveCount(0, { timeout: 5_000 });
    const paths = await vaultPaths(app);
    expect(paths.filter((p) => /\/sub\/?$|\/sub\//.test(p) && p.includes("evil")), "no path built from a slash").toEqual([]);
    expect(errors.take("slash rename")).toEqual([]);
  });

  test("keyboard: ArrowDown moves between rows and Enter opens the focused note", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Row one");
    await newNote(app, "Row two");
    await row(app, "Row one").click();
    await row(app, "Row one").press("ArrowDown");
    const focused = await app.evaluate(() => (document.activeElement?.textContent ?? "").trim());
    expect(focused).toContain("Row two");
    await app.keyboard.press("Enter");
    // The workspace opens notes in tabs; "Note title" is the /notes editor, not this one.
    await expect(app.getByRole("tab", { selected: true })).toContainText("Row two", { timeout: 15_000 });
    expect(errors.take("keyboard open")).toEqual([]);
  });

  test("context menu: Copy path shows the path toast", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Path note");
    const menu = await rowMenu(app, "Path note");
    await menu.getByRole("menuitem", { name: /Copy path/ }).click();
    await expect(app.locator(".toast-region").getByText(/Path copied/)).toBeVisible({ timeout: 5_000 });
    expect(errors.take("copy path")).toEqual([]);
  });

  test("context menu: Copy link shows the link toast", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Link note");
    const menu = await rowMenu(app, "Link note");
    await menu.getByRole("menuitem", { name: /Copy link/ }).click();
    await expect(app.locator(".toast-region").getByText(/Link copied/)).toBeVisible({ timeout: 5_000 });
    expect(errors.take("copy link")).toEqual([]);
  });

  test("drag: a note dropped on a folder gets that folder as its parent on disk", async ({ app }) => {
    const errors = watchErrors(app);
    await newFolder(app, "Target box");
    await newNote(app, "Drag me");
    await dragRow(app, "Drag me", "Target box");
    // A folder is a note with `folder: true`; a move writes `parent: "[[Target box]]"` and keeps the path.
    const parentOf = async () => {
      const path = await findNoteFile(app, "Drag me");
      return path ? (((await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p), path)) as string | null) ?? "") : "";
    };
    await expect.poll(parentOf, { timeout: 10_000 }).toContain('parent: "[[Target box]]"');
    expect(errors.take("drag note")).toEqual([]);
  });

  test("a note named like one in a deleted project of the same name is still written", async ({ app }) => {
    // The recreated project opened on the old one's snapshot, whose stale "Again" row swallowed the new note.
    await newNote(app, "Again");
    await expect.poll(() => findNoteFile(app, "Again"), { timeout: 10_000 }).not.toBeNull();
    await deleteProject(app, SCRATCH);
    await createProject(app, SCRATCH);
    await openRoute(app, "/workspace");
    await showExplorer(app);
    await newNote(app, "Again");
    await expect.poll(() => findNoteFile(app, "Again"), { timeout: 10_000 }).not.toBeNull();
  });

  test("drag: a folder dropped on its own child is refused and nothing moves", async ({ app }) => {
    const errors = watchErrors(app);
    await newFolder(app, "Parent box");
    await row(app, "Parent box").hover();
    await app.getByRole("button", { name: "New folder here", exact: true }).first().click();
    const input = app.locator("input.explorer-inline-title");
    await input.fill("Child box");
    await input.press("Enter");
    await expect(row(app, "Child box")).toBeVisible({ timeout: 15_000 });
    const before = await vaultPaths(app);
    await dragRow(app, "Parent box", "Child box");
    await app.waitForTimeout(1_000);
    const after = await vaultPaths(app);
    expect(after.filter((p) => p.includes("Child box/Parent box"))).toEqual([]);
    expect(after.length).toBe(before.length);
    expect(errors.take("folder into child")).toEqual([]);
  });

  test("header buttons: New note, New folder and Hide explorer are all reachable", async ({ app }) => {
    const errors = watchErrors(app);
    await expect(app.getByRole("button", { name: "New note", exact: true })).toBeVisible();
    await expect(app.getByRole("button", { name: "New folder", exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Hide explorer", exact: true }).click();
    await expect(app.getByRole("button", { name: "Show explorer", exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Show explorer", exact: true }).click();
    await expect(app.getByRole("tree")).toBeVisible();
    expect(errors.take("header buttons")).toEqual([]);
  });

  test("deleting a note from the Notes screen waits for the Undo toast to close", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Undo me");
    await expect.poll(() => findNoteFile(app, "Undo me"), { timeout: 10_000 }).not.toBeNull();
    const toast = await deleteFromNotesScreen(app, "Undo me");
    await expect(toast.getByRole("button", { name: "Undo" })).toBeVisible({ timeout: 5_000 });
    // While the toast is open the file must still be on disk: the delete commits when it closes.
    expect(await findNoteFile(app, "Undo me")).not.toBeNull();
    await toast.getByRole("button", { name: "Dismiss" }).click();
    await expect.poll(() => findNoteFile(app, "Undo me"), { timeout: 10_000 }).toBeNull();
    expect(errors.take("undo delete")).toEqual([]);
  });
});

test.describe("projects screen", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    startProject ??= await currentProject(app);
    await openProjectsScreen(app);
  });

  test.afterEach(async ({ app }) => {
    await openProjectsScreen(app);
    await deleteProject(app, SCRATCH);
    if (startProject && (await currentProject(app)) !== startProject) await openProject(app, startProject);
  });

  test("empty project name cannot be created", async ({ app }) => {
    const errors = watchErrors(app);
    await app.getByRole("button", { name: "New project", exact: true }).first().click();
    await app.getByLabel("Name", { exact: true }).fill("   ");
    const submit = app.getByRole("button", { name: "Create project", exact: true });
    const disabled = await submit.isDisabled();
    if (!disabled) await submit.click();
    await app.waitForTimeout(800);
    expect(await app.getByRole("button", { name: "   ", exact: true }).count()).toBe(0);
    expect(await app.getByRole("button", { name: "Create project", exact: true }).count(), "dialog still open or closed without a project").toBeLessThanOrEqual(1);
    expect(errors.take("empty project")).toEqual([]);
  });

  test("a project name already in use is not created twice", async ({ app }) => {
    const errors = watchErrors(app);
    await createProject(app, SCRATCH);
    await openProjectsScreen(app);
    await app.getByRole("button", { name: "New project", exact: true }).first().click();
    await app.getByLabel("Name", { exact: true }).fill(SCRATCH);
    await app.getByRole("button", { name: "Create project", exact: true }).click();
    await app.waitForTimeout(1_000);
    await openProjectsScreen(app);
    await expect(app.getByRole("button", { name: SCRATCH, exact: true })).toHaveCount(1);
    expect(errors.take("duplicate project")).toEqual([]);
  });

  test("delete with the wrong confirm name leaves the project in place", async ({ app }) => {
    const errors = watchErrors(app);
    await createProject(app, SCRATCH);
    await openProjectsScreen(app);
    await app.getByRole("button", { name: `More actions for ${SCRATCH}`, exact: true }).click();
    await app.getByText("Delete project", { exact: true }).click();
    await app.getByLabel(/to confirm/).fill("not the name");
    const confirm = app.getByRole("button", { name: "Delete project", exact: true });
    if (await confirm.isEnabled()) await confirm.click();
    await app.waitForTimeout(800);
    await expect(app.getByRole("button", { name: SCRATCH, exact: true })).toHaveCount(1);
    await app.keyboard.press("Escape");
    await expect(app.getByLabel(/to confirm/), "Escape closes the confirm").toHaveCount(0);
    expect(errors.take("wrong confirm")).toEqual([]);
  });

  test("switching project from the projects screen opens the chosen one", async ({ app }) => {
    const errors = watchErrors(app);
    await createProject(app, SCRATCH);
    await openProjectsScreen(app);
    const other = startProject;
    if (!other) test.skip(true, "no start project to switch to");
    await app.getByRole("button", { name: other!, exact: true }).click();
    await waitForProject(app, other!);
    expect(await currentProject(app)).toBe(other);
    expect(errors.take("switch project")).toEqual([]);
  });
});

test.describe("editor tabs", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    startProject ??= await currentProject(app);
    await openRoute(app, "/dashboard");
    await openProjectsScreen(app);
    await deleteProject(app, SCRATCH);
    await createProject(app, SCRATCH);
    await openRoute(app, "/workspace");
    await showExplorer(app);
  });

  test.afterEach(async ({ app }) => {
    await openProjectsScreen(app);
    await deleteProject(app, SCRATCH);
    if (startProject && (await currentProject(app)) !== startProject) await openProject(app, startProject);
  });

  const tabs = (app: Page) => app.getByRole("tab");
  const tabLabels = async (app: Page) => (await tabs(app).allInnerTexts()).map((t) => t.trim());

  /** Creates three notes in the tree; each one opens in its own tab. */
  async function threeNotes(app: Page): Promise<void> {
    for (const name of ["Tab A", "Tab B", "Tab C"]) {
      await newNote(app, name);
      await expect(tabs(app).filter({ hasText: name })).toHaveCount(1, { timeout: 10_000 });
    }
  }

  test("opening notes adds one tab per note", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    const labels = await tabLabels(app);
    for (const name of ["Tab A", "Tab B", "Tab C"]) expect(labels.some((l) => l.includes(name))).toBe(true);
    expect(errors.take("open tabs")).toEqual([]);
  });

  test("the close button on a tab closes only that tab and keeps the note on disk", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await app.getByRole("button", { name: "Close Tab B", exact: true }).click();
    await expect(tabs(app).filter({ hasText: "Tab B" })).toHaveCount(0, { timeout: 5_000 });
    await expect(tabs(app)).toHaveCount(2);
    expect(await findNoteFile(app, "Tab B")).not.toBeNull();
    expect(errors.take("close x")).toEqual([]);
  });

  test("middle-click on a tab closes it", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab C" }).click({ button: "middle" });
    await expect(tabs(app).filter({ hasText: "Tab C" })).toHaveCount(0, { timeout: 5_000 });
    await expect(tabs(app)).toHaveCount(2);
    expect(errors.take("middle click")).toEqual([]);
  });

  test("Ctrl+W closes the active tab", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab C" }).click();
    await app.keyboard.press("Control+w");
    await expect(tabs(app)).toHaveCount(2, { timeout: 5_000 });
    await expect(tabs(app).filter({ hasText: "Tab C" })).toHaveCount(0);
    expect(errors.take("ctrl w")).toEqual([]);
  });

  test("closing the active tab selects a neighbour", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab B" }).click();
    await app.getByRole("button", { name: "Close Tab B", exact: true }).click();
    await expect(tabs(app)).toHaveCount(2, { timeout: 5_000 });
    await expect(app.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
    const selected = (await app.locator('[role="tab"][aria-selected="true"]').innerText()).trim();
    expect(selected.includes("Tab A") || selected.includes("Tab C"), `selected after close: ${selected}`).toBe(true);
    expect(errors.take("close active")).toEqual([]);
  });

  test("tab context menu: Close others keeps only the chosen tab", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab B" }).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Close others", exact: true }).click();
    await expect(tabs(app)).toHaveCount(1, { timeout: 5_000 });
    await expect(tabs(app).filter({ hasText: "Tab B" })).toHaveCount(1);
    expect(errors.take("close others")).toEqual([]);
  });

  test("tab context menu: Close to the right closes only later tabs", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab A" }).click({ button: "right" });
    await app.getByRole("menuitem", { name: "Close to the right", exact: true }).click();
    await expect(tabs(app)).toHaveCount(1, { timeout: 5_000 });
    await expect(tabs(app).filter({ hasText: "Tab A" })).toHaveCount(1);
    expect(errors.take("close right")).toEqual([]);
  });

  test("tab context menu: Close closes the clicked tab", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab A" }).click({ button: "right" });
    // The item's name carries its shortcut ("Close Ctrl+W").
    await app.getByRole("menuitem", { name: /^Close(?! others| to the right)/ }).click();
    await expect(tabs(app).filter({ hasText: "Tab A" })).toHaveCount(0, { timeout: 5_000 });
    await expect(tabs(app)).toHaveCount(2);
    expect(errors.take("menu close")).toEqual([]);
  });

  test("dragging a tab onto another reorders the tabs", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    const before = await tabLabels(app);
    await tabs(app).filter({ hasText: "Tab A" }).dragTo(tabs(app).filter({ hasText: "Tab C" }));
    await expect.poll(() => tabLabels(app), { timeout: 5_000 }).not.toEqual(before);
    const after = await tabLabels(app);
    expect(after.findIndex((l) => l.includes("Tab A"))).toBeGreaterThan(after.findIndex((l) => l.includes("Tab B")));
    expect(errors.take("drag reorder")).toEqual([]);
  });

  test("tab order survives a reload", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab C" }).dragTo(tabs(app).filter({ hasText: "Tab A" }));
    const beforeReload = await tabLabels(app);
    await app.reload();
    await showExplorer(app);
    await expect(tabs(app)).toHaveCount(beforeReload.length, { timeout: 30_000 });
    expect(await tabLabels(app)).toEqual(beforeReload);
    expect(errors.take("reload order")).toEqual([]);
  });

  test("renaming a note in the tree updates its tab title", async ({ app }) => {
    const errors = watchErrors(app);
    await newNote(app, "Old title");
    await expect(tabs(app).filter({ hasText: "Old title" })).toHaveCount(1, { timeout: 10_000 });
    await row(app, "Old title").click();
    await row(app, "Old title").press("F2");
    const input = app.locator("input.explorer-inline-title");
    await input.fill("New title");
    await input.press("Enter");
    await expect(tabs(app).filter({ hasText: "New title" })).toHaveCount(1, { timeout: 10_000 });
    await expect(tabs(app).filter({ hasText: "Old title" })).toHaveCount(0);
    expect(errors.take("rename tab")).toEqual([]);
  });

  test("deleting the open note closes its tab", async ({ app }) => {
    const errors = watchErrors(app);
    await threeNotes(app);
    await tabs(app).filter({ hasText: "Tab B" }).click();
    const toast = await deleteFromNotesScreen(app, "Tab B");
    await toast.getByRole("button", { name: "Dismiss" }).click();
    await expect.poll(() => findNoteFile(app, "Tab B"), { timeout: 10_000 }).toBeNull();
    await openRoute(app, "/workspace");
    // The workspace restores its tabs once it has loaded, as after a reload.
    await expect(tabs(app)).toHaveCount(2, { timeout: 30_000 });
    await expect(tabs(app).filter({ hasText: "Tab B" })).toHaveCount(0);
    expect(errors.take("delete open")).toEqual([]);
  });
});
