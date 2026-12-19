/**
 * Git and wiki corners in a fresh project: the git screen's empty state (or its repo view), the wiki's header link,
 * the "Choose what to scan" picker (select none / all / one, Cancel) and the health buttons on a project with no wiki.
 * No scan is run: a scan queues review items and, with a model set, costs money.
 * Writes only inside the scratch project `e2e-explore-git-wiki`, made on the first test and deleted after the last.
 *
 * Selectors:
 * - features/sync/ui/git-screen.tsx: heading "No repository connected", "Open settings", or "Sync now".
 * - features/wiki/ui/wiki-screen.tsx: ⋯ "Open review queue", "Choose what to scan…", "Select none", "Select all",
 *   "Scan <n> document(s)", "Cancel", "Re-check", "Rebuild index page"; errors are p.error[role=alert].
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import { currentProject, deleteProject, expect, openInProject, openProject, openRoute, test } from "./dev-app";
import { createProject, devPage, newNote, showExplorer } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-git-wiki";
const NOTES = ["Wiki source one", "Wiki source two"];

test.describe("git and wiki explorer", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current === SCRATCH) return;
    startProject ??= current;
    await deleteProject(app, SCRATCH);
    await createProject(app, SCRATCH);
    await openRoute(app, "/workspace");
    await showExplorer(app);
    for (const name of NOTES) await newNote(app, name);
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  test("git shows its empty state with a working Open settings, or the repo view", async ({ app }) => {
    const errors = watchErrors(app);
    await openInProject(app, "/git");
    const empty = app.getByRole("heading", { name: "No repository connected" });
    const sync = app.getByRole("button", { name: "Sync now", exact: true });
    await expect(empty.or(sync)).toBeVisible({ timeout: 30_000 });
    if (await empty.isVisible()) {
      await app.getByRole("link", { name: "Open settings" }).or(app.getByRole("button", { name: "Open settings" })).first().click();
      await expect(app).toHaveURL(/\/settings/);
    } else {
      await expect(sync).toBeEnabled();
    }
    const issues = errors.take("git-empty");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Open review queue goes to the review screen", async ({ app }) => {
    await openInProject(app, "/wiki");
    await app.locator(".screen-head").getByRole("button", { name: "More actions" }).click();
    await app.getByRole("menuitem", { name: "Open review queue" }).click();
    await expect(app).toHaveURL(/\/ai-review/);
  });

  test("the scan picker lists the notes and counts select none, one and all", async ({ app }) => {
    const errors = watchErrors(app);
    await openInProject(app, "/wiki");
    await app.getByRole("button", { name: "Choose what to scan…" }).click();
    for (const name of NOTES) await expect(app.locator(".wiki-source-list").getByText(name, { exact: true })).toBeVisible();
    const total = await app.locator(".wiki-source-list input[type=checkbox]").count();
    expect(total, "both scratch notes listed").toBeGreaterThanOrEqual(NOTES.length);

    await app.getByRole("button", { name: "Select none" }).click();
    await expect(app.getByText(`0 of ${total} selected.`)).toBeVisible();
    await expect(app.getByRole("button", { name: /^Scan 0 documents$/ }), "nothing to scan").toBeDisabled();

    await app.locator(".wiki-source-list label").filter({ hasText: NOTES[0] }).locator("input").check();
    await expect(app.getByText(`1 of ${total} selected.`)).toBeVisible();
    await expect(app.getByRole("button", { name: "Scan 1 document", exact: true })).toBeEnabled();

    await app.getByRole("button", { name: "Select all" }).click();
    await expect(app.getByText(`${total} of ${total} selected.`)).toBeVisible();

    await app.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(app.locator(".wiki-source-list")).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Choose what to scan…" })).toBeVisible();
    const issues = errors.take("wiki-picker");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Re-check and Rebuild index on a project with no wiki say so without other errors", async ({ app }) => {
    await openInProject(app, "/wiki");
    const alerts = app.locator("p.error[role=alert]");
    const recheck = app.getByRole("button", { name: "Re-check", exact: true });
    await recheck.click();
    await expect(recheck).toBeEnabled({ timeout: 30_000 });
    await expect(alerts.filter({ hasNotText: "There is no wiki yet" }), "Re-check error").toHaveCount(0);

    await app.getByRole("button", { name: "Rebuild index page", exact: true }).click();
    const done = app.getByText(/Index rebuilt — \d+ pages? listed\./);
    await expect(done.or(alerts.filter({ hasText: "There is no wiki yet" }))).toBeVisible({ timeout: 30_000 });
    await expect(alerts.filter({ hasNotText: "There is no wiki yet" }), "Rebuild index error").toHaveCount(0);
  });
});
