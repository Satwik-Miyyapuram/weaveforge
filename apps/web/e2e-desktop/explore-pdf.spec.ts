/**
 * PDF reader corners that release-098-pdfium.spec.ts (paint, zoom keys, scroll) and release-098-pen.spec.ts (ink)
 * leave out: find (no match, wrap, Escape twice, Close search), the page number field's odd input, Previous/Next at
 * the ends, the zoom buttons at 25% and 400%, the View menu, Rotate four times round, Focus and the side panel.
 * Read-only on the Dev paper: zoom, page, rotation, focus and the side panel are put back after each test.
 * "Writing page" is left alone: it changes the paper's layout setting.
 *
 * Selectors:
 * - features/reader/ui/reader-search-bar.tsx: button "Find in document", searchbox "Find in document",
 *   `.pdf-reader-search-count` ("i/n", "0/0"), "Previous match", "Next match", "Close search"; Ctrl+F toggles.
 * - features/ink/ui/ink-bar-view.tsx: "Zoom out", "Zoom in", "Zoom, fit and rotate" (menu "View": Fit width,
 *   Fit page, Rotate), "Previous page", "Next page", spinbutton "Page number", `.ink-page-count` "Page p of n".
 * - features/reader/ui/pdf-reader/pdf-reader.tsx: region "PDF reader", "Focus" / "Exit focus" (Escape exits),
 *   "Hide the side panel" / "Show the side panel".
 * - crates/wf-core/src/reader/viewport.rs: zoom is held between 25% and 400%.
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { expect, openInProject, openRoute, test } from "./dev-app";
import { formatIssues, watchErrors } from "./sweep-checks";

const PAPER = "ai-stuff/papers/barlow-twins-self-supervised-learning-via-redundancy-reduction--5efc3f.paper.md";

const reader = (app: Page) => app.getByRole("region", { name: "PDF reader" });
const rows = (app: Page) => app.locator(".pdf-reader-page-row");
const viewButton = (app: Page) => app.getByRole("button", { name: "Zoom, fit and rotate" }).first();
const zoomPill = (app: Page) => app.locator(".ink-zoom-pill").filter({ has: viewButton(app) });
const pageField = (app: Page) => app.getByRole("spinbutton", { name: "Page number" }).first();

/** Page count from the bar's "Page p of n" label. */
async function pageOf(app: Page): Promise<{ page: number; pages: number }> {
  const label = (await app.locator(".ink-page-count").first().getAttribute("aria-label")) ?? "";
  const [, page, pages] = /Page (\d+) of (\d+)/.exec(label) ?? [];
  return { page: Number(page), pages: Number(pages) };
}

async function openPaper(app: Page): Promise<void> {
  await openInProject(app, "/papers");
  // page=1: else the reader reopens where the last run left it.
  await openRoute(app, "/reader?paper=" + encodeURIComponent(PAPER) + "&page=1");
  await expect(rows(app).first().locator("img.pdf-reader-bitmap[src]").first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => rows(app).first().locator(".pdf-reader-textlayer span").count(), { timeout: 30_000 }).toBeGreaterThan(20);
  await rows(app).first().click({ position: { x: 5, y: 5 } });
}

test.describe.configure({ mode: "serial" });

test.describe("PDF reader explorer", () => {
  test.beforeEach(async ({ app }) => {
    await openPaper(app);
  });

  test("find: no match, a common word that wraps both ways, Escape twice and Close search", async ({ app }) => {
    const errors = watchErrors(app);
    const box = app.getByRole("searchbox", { name: "Find in document" });
    const count = app.locator(".pdf-reader-search-count");
    await app.keyboard.press("Control+f");
    await expect(box, "Ctrl+F opens find with focus in the box").toBeFocused();
    await expect(count, "an empty box shows no count").toHaveCount(0);
    await box.press("Escape");
    await expect(box, "Escape on an empty box closes it").toHaveCount(0);
    await expect(app.getByRole("button", { name: "Find in document" }).first()).toBeVisible();

    await app.getByRole("button", { name: "Find in document" }).first().click();
    await box.fill("zqxjv-no-such-word");
    await expect(count).toHaveText("0/0");
    await expect(app.getByRole("button", { name: "Previous match" })).toBeDisabled();
    await expect(app.getByRole("button", { name: "Next match" })).toBeDisabled();
    await box.press("Enter");
    await expect(count, "Enter with no match stays put").toHaveText("0/0");

    await box.fill("the");
    // The count reads 0/0 until the document's text is in.
    await expect(count).toHaveText(/^0\/[1-9]\d*$/, { timeout: 30_000 });
    const total = Number(((await count.textContent()) ?? "0/0").split("/")[1]);
    expect(total, "a common word is found").toBeGreaterThan(1);
    await box.press("Enter");
    await expect(count).toHaveText(`1/${total}`);
    await box.press("Shift+Enter");
    await expect(count, "Shift+Enter from the first wraps to the last").toHaveText(`${total}/${total}`);
    await app.getByRole("button", { name: "Next match" }).click();
    await expect(count, "Next from the last wraps to the first").toHaveText(`1/${total}`);
    await expect(app.locator(".pdf-reader-search-count")).toBeVisible();

    await box.press("Escape");
    await expect(box, "first Escape clears the box").toHaveValue("");
    await expect(box).toBeVisible();
    await box.press("Escape");
    await expect(box, "second Escape closes it").toHaveCount(0);

    await app.getByRole("button", { name: "Find in document" }).first().click();
    await box.fill("the");
    await app.getByRole("button", { name: "Close search" }).click();
    await expect(box).toHaveCount(0);
    await expect(app.getByRole("button", { name: "Find in document" }).first()).toBeVisible();
    const issues = errors.take("pdf-find");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("page field: 0, -5, 2.6, a huge number and a blank all land on a real page; Previous/Next stop at the ends", async ({ app }) => {
    const errors = watchErrors(app);
    const { pages } = await pageOf(app);
    expect(pages, "paper has pages").toBeGreaterThan(3);
    await expect(app.getByRole("button", { name: "Previous page" }).first(), "Previous off on page 1").toBeDisabled();
    const cases: [string, number][] = [["0", 1], ["-5", 1], ["2.6", 3], ["99999", pages], ["2", 2]];
    try {
      for (const [typed, want] of cases) {
        await pageField(app).fill(typed);
        await pageField(app).press("Enter");
        await expect.poll(async () => (await pageOf(app)).page, { message: `typed ${typed}` }).toBe(want);
        await expect(pageField(app), `field shows ${want} after ${typed}`).toHaveValue(String(want));
      }
      await pageField(app).fill("");
      await pageField(app).blur();
      await expect(pageField(app), "blank goes back to the current page").toHaveValue("2");

      await pageField(app).fill(String(pages));
      await pageField(app).press("Enter");
      await expect(app.getByRole("button", { name: "Next page" }).first(), "Next off on the last page").toBeDisabled();
      await app.getByRole("button", { name: "Previous page" }).first().click();
      await expect.poll(async () => (await pageOf(app)).page).toBe(pages - 1);
      await app.getByRole("button", { name: "Next page" }).first().click();
      await expect.poll(async () => (await pageOf(app)).page).toBe(pages);
    } finally {
      await pageField(app).fill("1");
      await pageField(app).press("Enter");
    }
    const issues = errors.take("pdf-page-field");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("zoom buttons stop at 25% and 400%, and the View menu fits, rotates and closes on Escape", async ({ app }) => {
    const errors = watchErrors(app);
    const menu = app.getByRole("menu", { name: "View" });
    try {
      for (let i = 0; i < 15; i++) await zoomPill(app).getByRole("button", { name: "Zoom out", exact: true }).click();
      await expect(viewButton(app)).toHaveText(/^25%/);
      for (let i = 0; i < 15; i++) await zoomPill(app).getByRole("button", { name: "Zoom in", exact: true }).click();
      await expect(viewButton(app)).toHaveText(/^400%/);

      await viewButton(app).click();
      await expect(menu).toBeVisible();
      await app.keyboard.press("Escape");
      await expect(menu, "Escape closes the View menu").toHaveCount(0);

      await viewButton(app).click();
      await menu.getByText("Fit width", { exact: true }).click();
      await expect(menu, "choosing closes the menu").toHaveCount(0);
      await expect(viewButton(app)).not.toHaveText(/^400%/);

      const box = async () => (await rows(app).first().locator("img.pdf-reader-bitmap[src]").first().boundingBox())!;
      await viewButton(app).click();
      await menu.getByText("Fit page", { exact: true }).click();
      await expect(menu).toHaveCount(0);
      await app.waitForTimeout(800);
      const upright = await box();
      expect(upright.height, "portrait page").toBeGreaterThan(upright.width);
      for (let turn = 1; turn <= 4; turn++) {
        await viewButton(app).click();
        await menu.getByText("Rotate", { exact: true }).click();
        await expect
          .poll(async () => { const b = await box(); return b.width > b.height; }, { timeout: 10_000, message: `after ${turn} turns` })
          .toBe(turn % 2 === 1);
      }
    } finally {
      if (await menu.count()) await app.keyboard.press("Escape");
      await rows(app).first().click({ position: { x: 5, y: 5 } });
      await app.keyboard.press("Control+0");
    }
    const issues = errors.take("pdf-zoom-view");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("Focus goes in and out by button and Escape, and the side panel hides and comes back", async ({ app }) => {
    const errors = watchErrors(app);
    const exit = app.getByRole("button", { name: "Exit focus", exact: true });
    await app.getByRole("button", { name: "Focus", exact: true }).first().click();
    await expect(exit).toBeVisible();
    await reader(app).focus();
    await app.keyboard.press("Escape");
    await expect(exit, "Escape leaves focus").toHaveCount(0);
    await app.getByRole("button", { name: "Focus", exact: true }).first().click();
    await exit.click();
    await expect(exit).toHaveCount(0);

    const hide = app.getByRole("button", { name: "Hide the side panel" });
    const show = app.getByRole("button", { name: "Show the side panel" });
    const wasHidden = (await show.count()) > 0;
    try {
      if (wasHidden) await show.click();
      await hide.click();
      await expect(show).toBeVisible();
      await show.click();
      await expect(hide).toBeVisible();
    } finally {
      if (wasHidden && (await hide.count())) await hide.click();
    }
    const issues = errors.take("pdf-focus-side");
    expect(issues, formatIssues(issues)).toEqual([]);
  });
});
