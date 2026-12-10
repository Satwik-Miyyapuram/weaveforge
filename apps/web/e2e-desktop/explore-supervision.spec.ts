/**
 * Supervision and the old /org path, read-only: nothing here writes, since every supervision row lives on the server.
 * /supervision shows exactly one of its states for the signed-in Dev account (no profile, "You don't supervise
 * anyone.", "No students yet", or the team list); with a team, every member row selects its panel, every check-in in
 * "Reviewing" shows as a Snapshot, and "Sharing" leads to /shared. /org redirects to /settings.
 *
 * Selectors (apps/web/src/features/org/ui/supervision-screen.tsx):
 * - nav "Your team" with one RowButton per member (aria-current on the selected one).
 * - "Check-ins (n)", select "Reviewing", badges `.superv-source` reading "Live" or "Snapshot".
 * - ScreenHead ⋯ item "Sharing" (team) or EmptyState button "Open sharing" (no students).
 *
 * Bugs are recorded with test.fail() and a one-line reason; a test that starts passing then fails the run.
 */
import type { Page } from "@playwright/test";
import { expect, openInProject, test } from "./dev-app";
import { formatIssues, scanPage, watchErrors } from "./sweep-checks";

const STATES = /Could not load your profile|You don.t supervise anyone\.|No students yet|Your team/;

/** Opens /supervision and waits until it leaves its loader. */
async function openSupervision(app: Page): Promise<void> {
  await openInProject(app, "/supervision");
  await expect(app.locator("main").getByText(STATES).first()).toBeVisible({ timeout: 30_000 });
}

const team = (app: Page) => app.getByRole("navigation", { name: "Your team" });

test.describe("supervision explorer", () => {
  test("/org redirects to Settings", async ({ app }) => {
    const errors = watchErrors(app);
    await openInProject(app, "/org");
    await expect(app).toHaveURL(/\/settings\/?(\?|$)/, { timeout: 20_000 });
    const issues = errors.take("org-redirect");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("the screen shows one state, and with a team every member's panel and check-in opens clean", async ({ app }) => {
    test.setTimeout(5 * 60_000);
    const errors = watchErrors(app);
    await openSupervision(app);
    const shown = await app.locator("main").getByText(STATES).allInnerTexts();
    test.info().annotations.push({ type: "state", description: shown.join(" | ") });
    expect(new Set(shown.map((s) => s.match(STATES)![0])).size, "exactly one state").toBe(1);
    const scan = await scanPage(app, "supervision");
    expect(scan, formatIssues(scan)).toEqual([]);

    if (await team(app).count()) {
      const rows = team(app).getByRole("button");
      const count = await rows.count();
      expect(count, "a team lists someone").toBeGreaterThan(0);
      await expect(rows.first(), "the first member is selected on open").toHaveAttribute("aria-current", "true");
      for (let i = 0; i < count; i++) {
        await rows.nth(i).click();
        await expect(rows.nth(i)).toHaveAttribute("aria-current", "true");
        await expect(team(app).locator("[aria-current]"), "one member selected").toHaveCount(1);
        const checkins = app.getByRole("heading", { name: /^Check-ins \(\d+\)$/ });
        await expect(checkins.or(app.getByRole("alert")).first()).toBeVisible({ timeout: 30_000 });
        await expect(app.getByRole("alert"), `member ${i} loads without an error`).toHaveCount(0);
        const n = Number((await checkins.innerText()).match(/\d+/)![0]);
        const badge = app.locator(".superv-source").first();
        if (n === 0) {
          await expect(badge, "no check-ins shows live data").toHaveText("Live");
          continue;
        }
        const reviewing = app.getByLabel("Reviewing");
        const values = await reviewing.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
        expect(values).toHaveLength(n);
        await expect(reviewing, "the newest check-in is picked on open").toHaveValue(values[0]!);
        for (const v of values) {
          await reviewing.selectOption(v);
          await expect(badge).toHaveText("Snapshot");
        }
      }
      await app.locator(".screen-head").getByRole("button", { name: "More actions" }).click();
      await app.getByRole("menuitem", { name: "Sharing", exact: true }).click();
      await expect(app).toHaveURL(/\/shared\/?(\?|$)/, { timeout: 20_000 });
    } else if (await app.getByText("No students yet").count()) {
      await app.getByRole("button", { name: "Open sharing" }).or(app.getByRole("link", { name: "Open sharing" })).first().click();
      await expect(app).toHaveURL(/\/shared\/?(\?|$)/, { timeout: 20_000 });
    }
    const issues = errors.take("supervision");
    expect(issues, formatIssues(issues)).toEqual([]);
  });

  test("a reload on /supervision lands on the same state", async ({ app }) => {
    const errors = watchErrors(app);
    await openSupervision(app);
    const before = (await app.locator("main").getByText(STATES).first().innerText()).match(STATES)![0];
    await app.reload({ waitUntil: "load" });
    await expect(app.locator("main").getByText(STATES).first()).toBeVisible({ timeout: 30_000 });
    expect((await app.locator("main").getByText(STATES).first().innerText()).match(STATES)![0]).toBe(before);
    const issues = errors.take("supervision-reload");
    expect(issues, formatIssues(issues)).toEqual([]);
  });
});
