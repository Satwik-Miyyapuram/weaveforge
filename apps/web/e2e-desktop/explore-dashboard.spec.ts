/**
 * Dashboard customising, which no other desktop spec touches: Customize enters edit mode, a card's menu removes it, "Add
 * card" opens the picker (Escape closes it with nothing added, a row adds one), Reset layout restores the defaults and
 * its toast Undo puts the edited layout back, a drag by the grip moves a card, Done leaves edit mode, and the layout
 * survives a reload. The layout is saved per project (settings `dashboard.<projectId>`, 600 ms debounce), so every
 * write stays inside the scratch project `e2e-explore-dashboard`, made on the first test and deleted after the last.
 *
 * Selectors (apps/web/src/features/dashboard/ui):
 * - dashboard-edit-bar.tsx: header ⋯ "More actions" holds Customize and Reset layout; in edit mode "Add card", "Done", each card's "<label> options" menu holds "Remove card".
 * - dashboard-grid.tsx: `.dashboard-card` with `h3.dashboard-card-heading`; in edit mode `.dashboard-drag-handle`
 *   and the card menu `<label> options`.
 * - card-picker-sheet.tsx: Modal "Add card", one RowButton per card label.
 * - dashboard-screen.tsx: toast "Layout reset" with action "Undo".
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { currentProject, deleteProject, expect, openProject, openRoute, test } from "./dev-app";
import { createProject, devPage } from "./scratch";
import { formatIssues, watchErrors } from "./sweep-checks";

const SCRATCH = "e2e-explore-dashboard";

const cards = (app: Page) => app.locator(".dashboard-card");
const more = (app: Page) => app.locator("main").getByRole("button", { name: "More actions", exact: true }).first();
const done = (app: Page) => app.getByRole("button", { name: "Done", exact: true });

/** Card labels in reading order (top to bottom, then left to right). */
async function order(app: Page): Promise<string[]> {
  return cards(app).evaluateAll((els) =>
    els
      .map((el) => ({ r: el.getBoundingClientRect(), t: el.querySelector("h3.dashboard-card-heading")?.textContent ?? "" }))
      .sort((a, b) => Math.round(a.r.top) - Math.round(b.r.top) || a.r.left - b.r.left)
      .map((c) => c.t),
  );
}

/** Picks an item from the header ⋯ menu (Customize, Reset layout). */
async function headMenu(app: Page, item: string): Promise<void> {
  await more(app).click();
  await app.getByRole("menuitem", { name: item, exact: true }).click();
}

async function edit(app: Page): Promise<void> {
  await headMenu(app, "Customize");
  await expect(done(app)).toBeVisible();
}

/** Removes a card through its ⋯ menu in edit mode. */
async function remove(app: Page, label: string): Promise<void> {
  await app.getByRole("button", { name: `${label} options`, exact: true }).first().click();
  await app.getByRole("menuitem", { name: "Remove card", exact: true }).click();
}

/** Reset sits in the header ⋯, outside edit mode: leave edit mode, reset, and come back. */
async function reset(app: Page): Promise<void> {
  await finish(app);
  await headMenu(app, "Reset layout");
}

/** Leaves edit mode and waits past the 600 ms save debounce. */
async function finish(app: Page): Promise<void> {
  await done(app).click();
  await expect(more(app)).toBeVisible();
  await app.waitForTimeout(1_500);
}

test.describe.configure({ mode: "serial" });

test.describe("dashboard explorer", () => {
  let startProject: string | null = null;

  test.beforeEach(async ({ app }) => {
    const current = await currentProject(app);
    if (current !== SCRATCH) {
      startProject ??= current;
      await deleteProject(app, SCRATCH);
      await createProject(app, SCRATCH);
    }
    await openRoute(app, "/dashboard");
    await expect(more(app).or(app.getByRole("button", { name: "Customize", exact: true })).first()).toBeVisible({ timeout: 20_000 });
  });

  test.afterAll(async ({ dev }) => {
    const app = devPage(dev);
    if (!app) return;
    await deleteProject(app, SCRATCH);
    if (startProject) await openProject(app, startProject);
  });

  test("remove, add through the picker, Escape, Reset with Undo, and Done", async ({ app }) => {
    const errors = watchErrors(app);
    await edit(app);
    if ((await cards(app).count()) === 0) {
      await reset(app);
      await edit(app);
    }
    const start = await order(app);
    expect(start.length, "default layout has cards").toBeGreaterThan(1);
    await expect(app.locator(".dashboard-drag-handle"), "a grip per card").toHaveCount(start.length);

    const removed = start[0]!;
    await remove(app, removed);
    await expect(cards(app)).toHaveCount(start.length - 1);

    await app.getByRole("button", { name: "Add card", exact: true }).click();
    const picker = app.getByRole("dialog", { name: "Add card" });
    await expect(picker).toBeVisible();
    await app.keyboard.press("Escape");
    await expect(picker, "Escape closes the picker").toHaveCount(0);
    await expect(cards(app), "Escape adds nothing").toHaveCount(start.length - 1);

    await app.getByRole("button", { name: "Add card", exact: true }).click();
    await picker.getByRole("button", { name: removed, exact: true }).click();
    await expect(picker, "picking closes the picker").toHaveCount(0);
    await expect(cards(app)).toHaveCount(start.length);
    await expect(app.locator("h3.dashboard-card-heading", { hasText: removed })).toHaveCount(1);

    await remove(app, removed);
    const edited = await order(app);
    await reset(app);
    // Edit mode packs cards at other heights, so the view's order differs: compare which cards show.
    const sorted = async () => [...(await order(app))].sort();
    await expect.poll(sorted, { message: "Reset brings back the defaults" }).toEqual([...start].sort());
    await app.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(sorted, { message: "Undo restores the edited layout" }).toEqual([...edited].sort());
    await app.waitForTimeout(1_500);
    const undone = await order(app);

    await expect(app.locator(".dashboard-drag-handle"), "no grips outside edit mode").toHaveCount(0);
    await expect(app.getByRole("button", { name: / options$/ })).toHaveCount(0);
    await app.reload({ waitUntil: "load" });
    await expect.poll(() => order(app), { timeout: 20_000, message: "layout survives a reload" }).toEqual(undone);

    await headMenu(app, "Reset layout");
    await app.waitForTimeout(1_500);
    const issues = errors.take("dashboard-edit");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("dragging a card by its grip moves it, and the move is saved", async ({ app }) => {
    const errors = watchErrors(app);
    // Edit mode packs cards at other heights, so compare view-mode orders before and after.
    const shown = await order(app);
    await edit(app);
    const before = await order(app);
    const grip = app.locator(".dashboard-card").filter({ hasText: before[0]! }).locator(".dashboard-drag-handle").first();
    const last = cards(app).filter({ hasText: before[before.length - 1]! }).first();
    const from = (await grip.boundingBox())!;
    const to = (await last.boundingBox())!;
    await app.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await app.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await app.mouse.move(from.x + ((to.x + to.width / 2 - from.x) * i) / 12, from.y + ((to.y + to.height + 40 - from.y) * i) / 12);
    }
    await app.mouse.up();
    await expect.poll(() => order(app), { message: "first card no longer first" }).not.toEqual(before);
    const moved = await order(app);
    expect([...moved].sort(), "same cards, new order").toEqual([...before].sort());
    await finish(app);
    const saved = await order(app);
    expect(saved, "view shows the move").not.toEqual(shown);
    await app.reload({ waitUntil: "load" });
    await expect.poll(() => order(app), { timeout: 20_000, message: "move survives a reload" }).toEqual(saved);
    const issues = errors.take("dashboard-drag");
    expect(issues, formatIssues(issues)).toEqual([]);
  });
});
