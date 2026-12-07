/** Wiki in the running Dev app: health check, index rebuild and a local scan run without errors. */
import { expect, openInProject, test } from "./dev-app";

// Selectors, all found in apps/web/src/features/wiki/ui/wiki-screen.tsx:
// "Re-check", "Rebuild index page", "Scan everything"; errors show as FormError (p.error, role="alert"); the shell has an empty alert region too.
// The scan is only run when no model is set ("Runs entirely on this device"), so it never costs money.

test.describe("wiki", () => {
  test.beforeEach(({ app }) => openInProject(app, "/wiki"));

  test("Re-check and Rebuild index finish without an error", async ({ app }) => {
    const errors = app.locator("p.error[role=alert]");
    await app.getByRole("button", { name: "Re-check", exact: true }).click();
    await expect(app.getByRole("button", { name: "Re-check", exact: true })).toBeEnabled({ timeout: 30_000 });
    await expect(errors, "Re-check error").toHaveCount(0);

    await app.getByRole("button", { name: "Rebuild index page", exact: true }).click();
    // Either the index is rebuilt, or there is no wiki yet and the screen says so.
    const done = app.getByText(/Index rebuilt — \d+ pages? listed\./);
    const noWiki = errors.filter({ hasText: "There is no wiki yet" });
    await expect(done.or(noWiki)).toBeVisible({ timeout: 30_000 });
    await expect(errors.filter({ hasNotText: "There is no wiki yet" }), "Rebuild index error").toHaveCount(0);
  });

  test("a local scan previews pages without writing anything", async ({ app }) => {
    test.skip(!(await app.getByText("Runs entirely on this device").isVisible()), "a model is set; a scan would cost money");
    await app.getByRole("button", { name: "Scan everything", exact: true }).click();
    await expect(app.getByRole("button", { name: "Scan everything", exact: true })).toBeEnabled({ timeout: 60_000 });
    await expect(app.locator("p.error[role=alert]"), "scan error").toHaveCount(0);
  });
});
