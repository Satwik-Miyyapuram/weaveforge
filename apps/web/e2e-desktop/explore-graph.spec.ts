/**
 * Graph corners: the empty state, a lone note hidden while unlinked items are hidden (the default) with a hint that
 * shows it, the lone note drawn at the centre, click / right-click (pin) / drag on a node, pan
 * and wheel zoom on the background, and every drawer box and slider kept through a reload.
 * Writes only inside the scratch project `e2e-explore-graph`, made on the first test and deleted after the last.
 *
 * Selectors (apps/web/src/features/relations/ui):
 * - graph-screen.tsx: empty heading "Nothing to link yet", "Graph settings", canvas inside `.graph-stage`.
 * - graph-side-panel.tsx: complementary "<Kind> details", "Close panel".
 * - graph-settings-drawer.tsx: tabs Filters / Appearance / Physics / Actions, "Reset forces to default",
 *   "Unpin all (<n>)" / "No pinned nodes". "Export visible papers (.md)" is left alone: it opens a save dialog.
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Locator, Page } from "@playwright/test";
import { currentProject, deleteProject, expect, openInProject, openProject, openRoute, test } from "./dev-app";
import { createProject, devPage, newNote, showExplorer } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-graph";
const NOTE = "Graph lone note";

function canvas(app: Page): Locator {
  return app.locator(".graph-stage canvas").first();
}

function drawer(app: Page): Locator {
  return app.getByRole("complementary", { name: "Graph settings" });
}

function showUnlinked(app: Page): Locator {
  return app.getByRole("button", { name: "Show unlinked items", exact: true });
}

/** Opens the graph with the lone note drawn; `keepHidden` leaves the default that hides unlinked items alone. */
async function openGraph(app: Page, keepHidden = false): Promise<void> {
  await openInProject(app, "/graph");
  // A failed test restarts the worker, whose teardown deletes the scratch project, so the lone note may be gone.
  const empty = app.getByRole("heading", { name: "Nothing to link yet" });
  await canvas(app).or(empty).first().waitFor({ timeout: 30_000 });
  if (await empty.isVisible()) {
    await openRoute(app, "/workspace");
    await showExplorer(app);
    await newNote(app, NOTE);
    await openInProject(app, "/graph");
  }
  await expect(canvas(app)).toBeVisible({ timeout: 30_000 });
  if (keepHidden) {
    // Graph settings outlive a run, so an earlier run's Show unlinked may have turned the default off.
    const hide = (await openDrawerTab(app, "Filters")).getByRole("checkbox", { name: "Hide unlinked items" });
    if (!(await hide.isChecked())) await hide.check();
    await drawer(app).getByRole("button", { name: "Close settings" }).click();
  }
  if (!keepHidden && (await showUnlinked(app).isVisible())) await showUnlinked(app).click();
  // A node click seeds the local graph, which persists and draws the node off the canvas centre.
  // Local reads pressed only once the saved state has loaded; All clicked before that would race the load.
  if ((await app.getByRole("button", { name: "Local", exact: true }).getAttribute("aria-pressed")) === "true") {
    await app.getByRole("button", { name: "All", exact: true }).click();
  }
  // Let the force layout settle so the lone node sits at the centre.
  await app.waitForTimeout(2_500);
}

/** Clicks the canvas centre until the note panel opens; the layout may still drift for a moment. */
async function clickLoneNode(app: Page): Promise<void> {
  const box = (await canvas(app).boundingBox())!;
  const panel = app.getByRole("region", { name: "Note details" });
  await expect
    .poll(async () => {
      await app.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      return panel.count();
    }, { timeout: 20_000, intervals: [500, 1_000, 2_000] })
    .toBeGreaterThan(0);
}

/** Right-clicks the canvas centre until the Actions tab counts a pinned node. */
async function pinLoneNode(app: Page): Promise<void> {
  const box = (await canvas(app).boundingBox())!;
  await expect
    .poll(async () => {
      await app.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
      const pinned = await (await openDrawerTab(app, "Actions")).getByRole("button", { name: /^Unpin all/ }).count();
      await drawer(app).getByRole("button", { name: "Close settings" }).click();
      return pinned;
    }, { timeout: 20_000, intervals: [500, 1_000, 2_000] })
    .toBeGreaterThan(0);
}

async function openDrawerTab(app: Page, tab: string): Promise<Locator> {
  if (!(await drawer(app).isVisible())) await app.getByRole("button", { name: "Graph settings" }).first().click();
  await drawer(app).getByRole("tab", { name: tab, exact: true }).click();
  const panel = drawer(app).getByRole("tabpanel", { name: tab });
  await expect(panel).toBeVisible();
  return panel;
}

test.describe("graph explorer", () => {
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

  test("an empty project shows the empty state with no errors", async ({ app }) => {
    const errors = watchErrors(app);
    await openInProject(app, "/graph");
    await expect(app.getByRole("heading", { name: "Nothing to link yet" })).toBeVisible({ timeout: 30_000 });
    await expect(canvas(app)).toHaveCount(0);
    const issues = errors.take("graph-empty");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("a lone note is hidden by default, and the hint's Show unlinked items draws it", async ({ app }) => {
    const errors = watchErrors(app);
    await openRoute(app, "/workspace");
    await showExplorer(app);
    await newNote(app, NOTE);
    await openGraph(app, true);
    await expect(app.getByText("Items with no links are hidden.")).toBeVisible();
    await showUnlinked(app).click();
    await expect(showUnlinked(app)).toHaveCount(0);
    const filters = await openDrawerTab(app, "Filters");
    await expect(filters.getByRole("checkbox", { name: "Hide unlinked items" })).not.toBeChecked();
    await drawer(app).getByRole("button", { name: "Close settings" }).click();
    // The choice saves after a short debounce; the next test's page load would otherwise drop it.
    await expect
      .poll(async () => {
        const text = await app.evaluate(
          (p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>,
          `${SCRATCH}/.weaveforge/settings.json`,
        );
        return (JSON.parse(text || "{}") as { graph?: { settings?: { hideOrphans?: boolean } } }).graph?.settings?.hideOrphans;
      }, { timeout: 10_000 })
      .toBe(false);
    const issues = errors.take("graph-unlinked");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("a lone note is drawn, and a click opens its panel that Close panel shuts", async ({ app }) => {
    const errors = watchErrors(app);
    await openGraph(app);
    await clickLoneNode(app);
    const panel = app.getByRole("region", { name: "Note details" });
    await expect(panel.getByRole("heading", { name: NOTE })).toBeVisible();
    await panel.getByRole("button", { name: "Close panel" }).click();
    await expect(panel).toHaveCount(0);
    const issues = errors.take("graph-click");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("right-click pins the node and Unpin all clears it", async ({ app }) => {
    const errors = watchErrors(app);
    await openGraph(app);
    await pinLoneNode(app);
    const actions = await openDrawerTab(app, "Actions");
    await actions.getByRole("button", { name: /^Unpin all \(1\)/ }).click();
    await expect(actions.getByRole("button", { name: "No pinned nodes" })).toBeDisabled();
    await drawer(app).getByRole("button", { name: "Close settings" }).click();
    const issues = errors.take("graph-pin");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("dragging the node, panning the background and wheel zoom raise no errors", async ({ app }) => {
    const errors = watchErrors(app);
    await openGraph(app);
    const box = (await canvas(app).boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    // Node drag.
    await app.mouse.move(cx, cy);
    await app.mouse.down();
    await app.mouse.move(cx + 60, cy + 40, { steps: 8 });
    await app.mouse.up();
    // Background pan from a corner.
    await app.mouse.move(box.x + 20, box.y + 20);
    await app.mouse.down();
    await app.mouse.move(box.x + 120, box.y + 80, { steps: 8 });
    await app.mouse.up();
    // Zoom in and back out.
    for (const dy of [-400, -400, 800, 800]) {
      await app.mouse.move(cx, cy);
      await app.mouse.wheel(0, dy);
      await app.waitForTimeout(150);
    }
    await expect(canvas(app)).toBeVisible();
    // Drag may have pinned the node; leave none pinned.
    const actions = await openDrawerTab(app, "Actions");
    const unpin = actions.getByRole("button", { name: /^Unpin all/ });
    if (await unpin.count()) await unpin.click();
    await drawer(app).getByRole("button", { name: "Close settings" }).click();
    const issues = errors.take("graph-drag");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  for (const tab of ["Filters", "Appearance", "Physics"]) {
    test(`${tab}: every box and slider keeps its value through a reload`, async ({ app }) => {
      test.setTimeout(8 * 60_000);
      const errors = watchErrors(app);
      await openGraph(app);
      const panel = await openDrawerTab(app, tab);
      const controls = panel.locator("input[type=checkbox], input[type=range]");
      const count = await controls.count();
      const seen: string[] = [];
      for (let i = 0; i < count; i++) {
        let control = (await openDrawerTab(app, tab)).locator("input[type=checkbox], input[type=range]").nth(i);
        if (!(await control.count())) break;
        // A control off until another is set (the seed slider waits on its box) has no value to keep.
        if (await control.isDisabled()) continue;
        const kind = await control.getAttribute("type");
        const label = ((await control.evaluate((el) => el.closest("label")?.textContent ?? "")) || `${kind} ${i}`).trim();
        const before = kind === "checkbox" ? String(await control.isChecked()) : await control.inputValue();
        let after: string;
        if (kind === "checkbox") {
          await control.click();
          after = String(!(before === "true"));
        } else {
          const [min, max] = await control.evaluate((el) => [(el as HTMLInputElement).min, (el as HTMLInputElement).max]);
          after = before === max ? min : max;
          await control.fill(after);
        }
        try {
          // Past the 600 ms save debounce (use-graph-persisted-state.ts); a reload runs no unmount flush.
          await app.waitForTimeout(1_500);
          await app.reload();
          // Keep the hidden-items box as the reload left it: that box is one of the values under test.
          await openGraph(app, true);
          control = (await openDrawerTab(app, tab)).locator("input[type=checkbox], input[type=range]").nth(i);
          const now = kind === "checkbox" ? String(await control.isChecked()) : await control.inputValue();
          expect.soft(now, `${label} after reload`).toBe(after);
          seen.push(label);
        } finally {
          control = (await openDrawerTab(app, tab)).locator("input[type=checkbox], input[type=range]").nth(i);
          if (kind === "checkbox") {
            if (String(await control.isChecked()) !== before) await control.click();
          } else {
            await control.fill(before);
          }
        }
      }
      if (await drawer(app).isVisible()) await drawer(app).getByRole("button", { name: "Close settings" }).click();
      test.info().annotations.push({ type: "controls", description: seen.join(" | ") || "(none)" });
      const issues = errors.take(`graph-${tab}`);
      expect(issues, formatIssues(issues)).toEqual([]);
    });
  }

  test("Reset forces puts the physics sliders back to their defaults", async ({ app }) => {
    await openGraph(app);
    const panel = await openDrawerTab(app, "Physics");
    const sliders = panel.locator("input[type=range]");
    await panel.getByRole("button", { name: "Reset forces to default" }).click();
    const defaults = await sliders.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    const first = sliders.first();
    const max = await first.getAttribute("max");
    await first.fill(max === defaults[0] ? ((await first.getAttribute("min")) as string) : (max as string));
    await expect(first).not.toHaveValue(defaults[0]!);
    await panel.getByRole("button", { name: "Reset forces to default" }).click();
    await expect.poll(() => sliders.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(defaults);
    await drawer(app).getByRole("button", { name: "Close settings" }).click();
  });
});
