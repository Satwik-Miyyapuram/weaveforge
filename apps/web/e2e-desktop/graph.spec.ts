/** Graph in the running Dev app: focus, the settings drawer, search and the Link papers dialog work without writing. */
import { expect, openInProject, test } from "./dev-app";

// Selectors, all found in apps/web/src/features/relations/ui:
// - graph-screen.tsx: ⋯ "More actions" holding "Link papers", "Focus" / "Exit focus", IconButton "Graph settings", header search "Find node", bar chips Papers / Notes / Tags / Local / All.
// - graph-settings-drawer.tsx: aside "Graph settings", tabs Filters / Appearance / Physics / Actions, "Close settings".
// - add-edge-form.tsx: the Link papers modal closes with "Cancel".

test.describe("graph", () => {
  test.beforeEach(async ({ app }) => {
    await openInProject(app, "/graph");
    const empty = app.getByRole("heading", { name: "Nothing to link yet" });
    await expect(empty.or(app.getByRole("button", { name: "Graph settings" }))).toBeVisible({ timeout: 30_000 });
    test.skip(await empty.isVisible(), "Dev project has no papers or notes");
  });

  test("Focus keeps settings in its own bar and Exit focus leaves it", async ({ app }) => {
    await app.locator(".screen-head").getByRole("button", { name: "More actions" }).click();
    await app.getByRole("menuitem", { name: "Focus", exact: true }).click();
    await expect(app.locator(".graph-focus"), "focus view").toBeVisible();
    // The focus bar carries the settings button, and it still opens the drawer.
    await app.locator(".graph-focus-bar").getByRole("button", { name: "Graph settings" }).click();
    await expect(app.getByRole("complementary", { name: "Graph settings" })).toBeVisible();
    await app.getByRole("button", { name: "Close settings" }).click();
    await app.getByRole("button", { name: "Exit focus", exact: true }).click();
    await expect(app.locator(".graph-focus"), "focus left").toHaveCount(0);
    await expect(app.getByRole("button", { name: "Graph settings" })).toBeVisible();
  });

  test("the settings drawer opens every tab and closes by button and Escape", async ({ app }) => {
    const drawer = app.getByRole("complementary", { name: "Graph settings" });
    await app.getByRole("button", { name: "Graph settings" }).click();
    await expect(drawer).toBeVisible();
    for (const tab of ["Appearance", "Physics", "Actions", "Filters"]) {
      await drawer.getByRole("tab", { name: tab, exact: true }).click();
      await expect(drawer.getByRole("tabpanel", { name: tab }), `${tab} panel`).toBeVisible();
    }
    await drawer.getByRole("button", { name: "Close settings" }).click();
    await expect(drawer).toHaveCount(0);

    await app.getByRole("button", { name: "Graph settings" }).click();
    await expect(drawer).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(drawer, "Escape closes the drawer").toHaveCount(0);
  });

  test("a search with no match keeps the graph and the search box", async ({ app }) => {
    const eyebrow = app.locator("main").getByText(/\d+ items? · \d+ links?/).first();
    const counts = await eyebrow.textContent();
    const search = app.locator("main").getByRole("searchbox", { name: "Find node" }).or(app.locator("main").getByLabel("Find node")).first();
    try {
      await search.fill("zz-e2e-no-such-node");
      await expect(eyebrow, "search highlights, not filters").toHaveText(counts as string);
      await expect(search, "search box stays to clear the query").toBeVisible();
    } finally {
      // The query is saved with the graph settings; leave it empty.
      await search.fill("");
    }
    await expect(search).toHaveValue("");
  });

  test("Link papers opens a dialog that Cancel closes", async ({ app }) => {
    await app.locator(".screen-head").getByRole("button", { name: "More actions" }).click();
    const link = app.getByRole("menuitem", { name: "Link papers", exact: true });
    test.skip(await link.isDisabled(), "fewer than two papers");
    await link.click();
    const dialog = app.getByRole("dialog", { name: "Link papers" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(app.locator("p.error[role=alert]")).toHaveCount(0);
  });

  test("the Papers chip hides paper dots and the count follows", async ({ app }) => {
    const eyebrow = app.locator("main").getByText(/\d+ items? · \d+ links?/).first();
    const before = await eyebrow.textContent();
    const papers = app.locator(".graph-stage-bar").getByRole("button", { name: "Papers", exact: true });
    await expect(papers).toHaveAttribute("aria-pressed", "true");
    await papers.click();
    try {
      await expect(papers).toHaveAttribute("aria-pressed", "false");
      await expect(eyebrow, "count drops the papers").not.toHaveText(before as string);
    } finally {
      await papers.click();
    }
    await expect(eyebrow).toHaveText(before as string);
  });
});
