/**
 * Research screens' corners that create-flows.spec.ts leaves out: every screen's empty state in a fresh project,
 * an empty name, Escape on a half-filled form, an odd long name (quotes, slash, colon, hash, link brackets, emoji)
 * that must round-trip through disk and a reload, and Undo on the delete toast bringing the item back.
 * Writes only inside the scratch project `e2e-explore-research`, made on the first test and deleted after the last.
 *
 * Selectors are the ones create-flows.spec.ts documents; the log form is left out of the name cases because its
 * body is an editor, not a labelled name box.
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { currentProject, deleteProject, expect, openInProject, openProject, test } from "./dev-app";
import { cardMenu, createProject, devPage, findFileWith } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-research";
const ROUTES = ["/log", "/plan", "/experiments", "/papers", "/report", "/lists"];

type Form = { route: string; open: string; field: string; submit: string; deleteLabel: string; papers?: boolean };

const FORMS: Form[] = [
  { route: "/plan", open: "New milestone", field: "Milestone", submit: "Create", deleteLabel: "Delete milestone" },
  { route: "/experiments", open: "New experiment", field: "Name", submit: "Create", deleteLabel: "Delete experiment" },
  { route: "/papers", open: "Add paper", field: "Title", submit: "Add paper", deleteLabel: "Delete paper", papers: true },
  { route: "/report", open: "New section", field: "Section title", submit: "Create", deleteLabel: "Delete section" },
  { route: "/lists", open: "New list", field: "List name", submit: "Create", deleteLabel: "Delete list" },
];

/** Every file path under the scratch project, dot folders skipped. */
function scratchFiles(app: Page): Promise<string[]> {
  return app.evaluate(async (root) => {
    const wf = (window as any).weaveforge;
    const out: string[] = [];
    let level = [root];
    for (let depth = 0; depth < 6 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          if ((e.path.split("/").pop() ?? "").startsWith(".")) continue;
          if (e.kind === "dir") next.push(e.path);
          else out.push(e.path);
        }
      }
      level = next;
    }
    return out.sort();
  }, SCRATCH);
}

async function openForm(app: Page, form: Form) {
  await openInProject(app, form.route);
  await app.getByRole("button", { name: form.open, exact: true }).first().click();
  const dialog = app.getByRole("dialog");
  await expect(dialog.getByLabel(form.field, { exact: true })).toBeVisible({ timeout: 15_000 });
  return dialog;
}

/** Papers rows have no menu; switch to cards and say whether to switch back. */
async function showCards(app: Page, form: Form): Promise<boolean> {
  if (form.route !== "/papers") return false;
  const layout = app.getByRole("tablist", { name: "Papers layout" });
  const wasList = (await layout.getByRole("tab", { name: "List" }).getAttribute("aria-selected")) === "true";
  await layout.getByRole("tab", { name: "Cards" }).click();
  return wasList;
}

test.describe("research screens explorer", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current === SCRATCH) return;
    startProject ??= current;
    await deleteProject(app, SCRATCH);
    await createProject(app, SCRATCH);
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  for (const route of ROUTES) {
    test(`${route}: an empty project shows the screen with no errors`, async ({ app }) => {
      const errors = watchErrors(app);
      await openInProject(app, route);
      await expect(app.locator("main")).toBeVisible({ timeout: 30_000 });
      await app.waitForTimeout(1_500);
      expect((await app.locator("main").innerText()).trim().length, "screen shows something").toBeGreaterThan(0);
      const issues = errors.take(`empty-${route}`);
      expect(issues, formatIssues(issues)).toEqual([]);
    });
  }

  for (const form of FORMS) {
    test(`${form.route}: an empty or blank name writes nothing`, async ({ app }) => {
      const before = await scratchFiles(app);
      const dialog = await openForm(app, form);
      const submit = dialog.getByRole("button", { name: form.submit, exact: true });
      for (const value of ["", "   "]) {
        await dialog.getByLabel(form.field, { exact: true }).fill(value);
        if (await submit.isEnabled()) await submit.click();
        await app.waitForTimeout(1_000);
        expect(await scratchFiles(app), `name ${JSON.stringify(value)} wrote a file`).toEqual(before);
      }
      if (await dialog.count()) await app.keyboard.press("Escape");
    });

    test(`${form.route}: Escape on a half-filled form closes it and writes nothing`, async ({ app }) => {
      const marker = `e2e-escape-${Date.now()}`;
      const dialog = await openForm(app, form);
      await dialog.getByLabel(form.field, { exact: true }).fill(marker);
      await app.keyboard.press("Escape");
      await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 5_000 });
      await app.waitForTimeout(1_000);
      expect(await findFileWith(app, marker, form.papers), "file written").toBeNull();
      await expect(app.getByText(marker)).toHaveCount(0);
    });

    test(`${form.route}: an odd long name round-trips, and Undo on delete brings it back`, async ({ app }) => {
      const errors = watchErrors(app);
      const marker = `e2e-odd-${Date.now()}`;
      const name = `${marker} "quoted" a/b: c #tag [[link]] é✓ ${"long ".repeat(30).trim()}`;
      const dialog = await openForm(app, form);
      await dialog.getByLabel(form.field, { exact: true }).fill(name);
      await dialog.getByRole("button", { name: form.submit, exact: true }).click();
      let restoreList = false;
      try {
        await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 15_000 });
        await expect(app.getByText(marker).first(), "listed").toBeVisible({ timeout: 15_000 });
        await expect.poll(() => findFileWith(app, marker, form.papers), { timeout: 15_000, message: "on disk" }).not.toBeNull();
        const path = (await findFileWith(app, marker, form.papers)) as string;
        expect(path.startsWith(`${SCRATCH}/`), `written inside the project: ${path}`).toBe(true);
        const text = (await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p), path)) as string;
        expect.soft(text, "full name kept on disk").toContain("é✓");

        await app.reload();
        await expect(app.getByText(marker).first(), "listed after reload").toBeVisible({ timeout: 30_000 });
        await expect.soft(app.getByText(name, { exact: true }).first(), "whole name shown after reload").toBeVisible();

        restoreList = await showCards(app, form);
        const menu = app.getByRole("button", { name: new RegExp(`More actions for .*${marker}`) }).first();
        await menu.click();
        await cardMenu(app).getByRole("menuitem", { name: form.deleteLabel, exact: true }).click();
        await app.locator(".toast").filter({ has: app.getByRole("button", { name: "Undo" }) }).last().getByRole("button", { name: "Undo" }).click();
        await expect(app.getByText(marker).first(), "back after Undo").toBeVisible({ timeout: 15_000 });
        await app.waitForTimeout(1_500);
        expect(await findFileWith(app, marker, form.papers), "file kept after Undo").toBe(path);
        await app.reload();
        await expect(app.getByText(marker).first(), "still there after reload").toBeVisible({ timeout: 30_000 });
      } finally {
        if (restoreList) await app.getByRole("tablist", { name: "Papers layout" }).getByRole("tab", { name: "List" }).click();
        const left = await findFileWith(app, marker, form.papers);
        if (left) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), left);
      }
      const issues = errors.take(`odd-${form.route}`);
      expect(issues, formatIssues(issues)).toEqual([]);
    });
  }
});
