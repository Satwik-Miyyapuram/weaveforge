/** Settings in the running Dev app: a changed preference is kept across a reload. */
import type { Page } from "@playwright/test";
import { expect, openInProject, test } from "./dev-app";

// Selectors, all found in apps/web/src/features/settings/ui:
// - Groups: settings-screen.tsx rail buttons named "<label> <hint>", e.g. "Appearance Theme, tint, text"; panel id "settings-appearance".
// - Theme radios: theme-card-picker.tsx, radio inputs named "lightTheme" / "darkTheme" (appearance-panel.tsx).

/** The checked radio's value in a theme group. */
function checkedTheme(page: Page, group: string): Promise<string | null> {
  return page.locator(`input[type=radio][name=${group}]:checked`).getAttribute("value");
}

async function openAppearance(page: Page) {
  await openInProject(page, "/settings");
  await page.getByRole("button", { name: "Appearance Theme, tint, text", exact: true }).click();
  await expect(page.locator("#settings-appearance")).toBeVisible({ timeout: 15_000 });
}

test.describe("settings", () => {
  for (const group of ["lightTheme", "darkTheme"]) {
    test(`${group}: a picked theme survives reload`, async ({ app }) => {
      await openAppearance(app);
      const before = await checkedTheme(app, group);
      const radios = app.locator(`input[type=radio][name=${group}]`);
      const other = radios.and(app.locator(":not(:checked)")).first();
      const picked = (await other.getAttribute("value")) as string;
      try {
        await other.check();
        await expect.poll(() => checkedTheme(app, group)).toBe(picked);
        await app.reload();
        await openAppearance(app);
        expect(await checkedTheme(app, group), "theme after reload").toBe(picked);
      } finally {
        // Put the Dev user's theme back.
        if (before) {
          await openAppearance(app);
          await app.locator(`input[type=radio][name=${group}][value="${before}"]`).check();
          await expect.poll(() => checkedTheme(app, group)).toBe(before);
        }
      }
    });
  }
});
