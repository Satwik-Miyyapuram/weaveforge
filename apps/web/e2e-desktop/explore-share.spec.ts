/**
 * Share dialog corners, read-only: nothing is granted, because a grant writes a row on the server. Covers a note's
 * Share button and the blanket "Share plan" button: the dialog (or the "not available yet" notice) opens, the people
 * search narrows to "No people match.", ticking a person counts up the Share button and unticking counts it back,
 * Share stays off with nobody ticked, the permission list offers only what the item allows, and Escape or Close
 * leaves with no share made. release-098-sharing-papers.spec.ts covers "Shared with you".
 * Writes only inside the scratch project `e2e-explore-share`, made on the first test and deleted after the last.
 *
 * Selectors (apps/web/src/features/sharing/ui):
 * - share-button.tsx: button "Share" (or its label, e.g. "Share plan"); dialog titled `Share: <title>`.
 * - share-dialog.tsx: "Not shared with anyone yet.", heading "Add people", select "Permission", button
 *   "Share" / "Share (n)", "Remove" per row.
 * - member-picker.tsx: textbox "Search people", rows `label.mp-row` with a checkbox, "No people match.".
 * - sharing-later-notice.tsx: the files-mode notice with a "Close" button.
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Locator, Page } from "@playwright/test";
import { currentProject, deleteProject, expect, openInProject, openProject, openRoute, test } from "./dev-app";
import { createProject, devPage, newNote, showExplorer } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-share";
const NOTE = "Share explore note";

/** Opens the note's reading view through the Jump to palette, which links notes to /notes?page=… */
async function openNoteView(app: Page): Promise<void> {
  await app.locator("body").click({ position: { x: 2, y: 2 } });
  await app.keyboard.press("Control+k");
  const palette = app.getByRole("dialog", { name: "Jump to" });
  await palette.getByRole("textbox", { name: "Search" }).fill(NOTE);
  await expect(palette.getByRole("option").filter({ hasText: NOTE }).first()).toBeVisible({ timeout: 15_000 });
  await palette.getByRole("option").filter({ hasText: NOTE }).first().getByRole("button").click();
  await expect(app).toHaveURL(/\/notes\/?\?page=/);
}

/** Walks the open dialog without granting anything; returns whether it was the full dialog. */
async function exercise(app: Page, dialog: Locator, permissions: string[]): Promise<boolean> {
  // The dialog's X is also named Close; the notice's button is the one with the word on it.
  const notice = dialog.getByRole("button", { name: "Close", exact: true }).and(dialog.getByText("Close", { exact: true }));
  const addPeople = dialog.getByRole("heading", { name: "Add people" });
  await expect(addPeople.or(notice).first()).toBeVisible({ timeout: 15_000 });
  if (!(await addPeople.count())) {
    await notice.click();
    await expect(dialog).toHaveCount(0);
    return false;
  }
  const share = dialog.getByRole("button", { name: /^Share( \(\d+\))?$/ });
  await expect(share, "Share off with nobody ticked").toBeDisabled();
  await expect(dialog.getByText("Not shared with anyone yet."), "a fresh item has no shares").toBeVisible();

  const permission = dialog.getByLabel("Permission", { exact: true });
  const offered = await permission.locator("option").allInnerTexts();
  expect(offered, "permission choices").toEqual(permissions);
  for (const label of offered) {
    await permission.selectOption({ label });
    await expect(share, `choosing ${label} grants nothing`).toBeDisabled();
  }

  const people = dialog.locator("label.mp-row input[type=checkbox]");
  const count = await people.count();
  if (count > 0) {
    await people.first().check();
    await expect(share).toHaveText("Share (1)");
    await expect(share).toBeEnabled();
    if (count > 1) {
      await people.nth(1).check();
      await expect(share).toHaveText("Share (2)");
      await people.nth(1).uncheck();
    }
    await people.first().uncheck();
    await expect(share).toHaveText("Share");
    await expect(share).toBeDisabled();
  }
  const search = dialog.getByRole("textbox", { name: "Search people" });
  await search.fill("zqxjv-nobody");
  await expect(dialog.locator(".mp-empty")).toBeVisible();
  await expect(people).toHaveCount(0);
  await search.fill("");
  await expect(people).toHaveCount(count);

  await app.keyboard.press("Escape");
  await expect(dialog, "Escape closes").toHaveCount(0);
  return true;
}

test.describe("share dialog explorer", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current === SCRATCH) return;
    startProject ??= current;
    await deleteProject(app, SCRATCH);
    await createProject(app, SCRATCH);
    await openRoute(app, "/workspace");
    await showExplorer(app);
    await newNote(app, NOTE);
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  test("a note's Share dialog counts ticks, offers view, comment and edit, and closes having shared nothing", async ({ app }) => {
    const errors = watchErrors(app);
    await openNoteView(app);
    const dialog = app.getByRole("dialog", { name: `Share: ${NOTE}` });
    await app.getByRole("button", { name: "Share", exact: true }).first().click();
    const full = await exercise(app, dialog, ["Can view", "Can comment", "Can edit"]);
    if (full) {
      await app.getByRole("button", { name: "Share", exact: true }).first().click();
      await expect(dialog.getByText("Not shared with anyone yet."), "still unshared on reopen").toBeVisible({ timeout: 15_000 });
      await app.keyboard.press("Escape");
    }
    const issues = errors.take("share-note");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Share plan opens the blanket dialog or the one-at-a-time notice, and closes clean", async ({ app }) => {
    const errors = watchErrors(app);
    await openInProject(app, "/plan");
    // Share plan shows only once the plan has a milestone.
    const share = app.getByRole("button", { name: "Share plan", exact: true });
    if (!(await share.count())) {
      await app.getByRole("button", { name: "New milestone", exact: true }).first().click();
      const form = app.getByRole("dialog");
      await form.getByLabel("Milestone", { exact: true }).fill("Share explore milestone");
      await form.getByRole("button", { name: "Create", exact: true }).click();
      await expect(form).toHaveCount(0);
    }
    await share.click();
    const dialog = app.getByRole("dialog", { name: "Share your whole plan" });
    await expect(dialog).toBeVisible();
    await exercise(app, dialog, ["Can view", "Can comment"]);
    const issues = errors.take("share-plan");
    expect(issues, formatIssues(issues)).toEqual([]);
  });
});
