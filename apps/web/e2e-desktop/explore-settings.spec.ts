/**
 * Settings corners: every tab opens without errors, and every on/off box and select on the local-only tabs keeps
 * its new value through a reload. Each change is put back in a finally, so the Dev user's settings stay as found.
 *
 * Selectors (apps/web/src/features/settings/ui/settings-screen.tsx):
 * - Rail groups are buttons named "<label> <hint>"; a group with more than one tab shows `#settings-tab-<id>` buttons.
 * - The open tab is the visible `role="tabpanel"`.
 * Controls on account, sync, AI, tokens and data tabs are only opened, never changed: they reach servers or cost money.
 */
import type { Locator, Page } from "@playwright/test";
import { expect, openInProject, test } from "./dev-app";
import { formatIssues, watchErrors } from "./sweep-checks";

/** Tab id → its rail group's visible label. */
const TABS: [string, string][] = [
  ["account", "Account"],
  ["org", "Account"],
  ["tokens", "Account"],
  ["appearance", "Appearance"],
  ["editor", "Editor and writing"],
  ["paste", "Editor and writing"],
  ["workspace", "Editor and writing"],
  ["search", "Search and AI"],
  ["ai", "Search and AI"],
  ["sync", "Sync and integrations"],
  ["integrations", "Sync and integrations"],
  ["calendar", "Sync and integrations"],
  ["data", "Data and updates"],
  ["updates", "Data and updates"],
];

/** Tabs whose boxes are changed and reloaded; every other tab is only opened. */
const LOCAL_TABS = new Set(["appearance", "editor", "paste", "workspace", "search"]);

/**
 * A box or select whose label matches is never changed: it reaches the network, other devices or disk layout.
 * "meaning" is search by meaning, which downloads a model the moment it is ticked.
 */
const HANDS_OFF = /sync|github|share|upload|telemetry|crash|delete|index|download|remote|backup|update|folder|cloud|meaning/i;

async function openTab(app: Page, tab: string, group: string): Promise<Locator> {
  await openInProject(app, "/settings");
  await app.getByRole("button", { name: new RegExp(`^${group}`) }).first().click();
  const tabButton = app.locator(`#settings-tab-${tab}`);
  if (await tabButton.count()) await tabButton.click();
  const panel = app.locator("[role=tabpanel]:visible").first();
  await expect(panel).toBeVisible({ timeout: 15_000 });
  return panel;
}

/** A control's accessible name, or the text of the label around it. */
async function nameOf(control: Locator): Promise<string> {
  return control.evaluate((el) => {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria;
    const id = el.id;
    const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    return (byFor ?? el.closest("label"))?.textContent?.trim() ?? "";
  });
}

function boxes(panel: Locator): Locator {
  return panel.locator("input[type=checkbox]:visible:enabled, [role=switch]:visible:not([aria-disabled=true])");
}

async function isOn(control: Locator): Promise<boolean> {
  return control.evaluate((el) =>
    el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true",
  );
}

test.describe("settings explorer", () => {
  for (const [tab, group] of TABS) {
    test(`${tab}: opens with no errors`, async ({ app }) => {
      const errors = watchErrors(app);
      await openInProject(app, "/settings");
      await app.getByRole("button", { name: new RegExp(`^${group}`) }).first().click();
      test.skip(tab === "org" && !(await app.locator("#settings-tab-org").count()), "no lab on this account");
      const panel = await openTab(app, tab, group);
      expect((await panel.innerText()).trim().length, "tab shows something").toBeGreaterThan(0);
      const issues = errors.take(`settings-${tab}`);
      expect(issues, formatIssues(issues)).toEqual([]);
    });
  }

  for (const tab of LOCAL_TABS) {
    const group = TABS.find(([t]) => t === tab)![1];

    test(`${tab}: every on/off box keeps its value through a reload`, async ({ app }) => {
      test.setTimeout(10 * 60_000);
      const errors = watchErrors(app);
      let panel = await openTab(app, tab, group);
      const count = await boxes(panel).count();
      const checked: string[] = [];
      for (let i = 0; i < count; i++) {
        panel = await openTab(app, tab, group);
        const box = boxes(panel).nth(i);
        if (!(await box.count())) break;
        const name = await nameOf(box);
        if (!name || HANDS_OFF.test(name)) continue;
        const before = await isOn(box);
        try {
          await box.click();
          await expect.poll(() => isOn(box), { message: `${name} flips` }).toBe(!before);
          // Past the 600 ms appearance save debounce: a test reload is not a user close, so no close flush runs.
          await app.waitForTimeout(1_500);
          await app.reload();
          panel = await openTab(app, tab, group);
          const again = boxes(panel).nth(i);
          expect.soft(await nameOf(again), `box ${i} is the same after reload`).toBe(name);
          expect.soft(await isOn(again), `${name} after reload`).toBe(!before);
          checked.push(name);
        } finally {
          panel = await openTab(app, tab, group);
          const restore = boxes(panel).nth(i);
          if ((await restore.count()) && (await isOn(restore)) !== before) await restore.click();
        }
      }
      test.info().annotations.push({ type: "boxes", description: checked.join(" | ") || "(none)" });
      const issues = errors.take(`settings-${tab}-boxes`);
      expect(issues, formatIssues(issues)).toEqual([]);
    });

    test(`${tab}: every select keeps a new choice through a reload`, async ({ app }) => {
      test.setTimeout(10 * 60_000);
      const errors = watchErrors(app);
      let panel = await openTab(app, tab, group);
      const selects = () => panel.locator("select:visible:enabled");
      const count = await selects().count();
      for (let i = 0; i < count; i++) {
        panel = await openTab(app, tab, group);
        const select = selects().nth(i);
        const name = await nameOf(select);
        if (HANDS_OFF.test(name)) continue;
        const before = await select.inputValue();
        const values = await select.locator("option:not([disabled])").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
        const next = values.find((v) => v !== before);
        if (next === undefined) continue;
        try {
          await select.selectOption(next);
          // Past the 600 ms appearance save debounce: a test reload is not a user close, so no close flush runs.
          await app.waitForTimeout(1_500);
          await app.reload();
          panel = await openTab(app, tab, group);
          expect.soft(await selects().nth(i).inputValue(), `${name || `select ${i}`} after reload`).toBe(next);
        } finally {
          panel = await openTab(app, tab, group);
          await selects().nth(i).selectOption(before);
        }
      }
      const issues = errors.take(`settings-${tab}-selects`);
      expect(issues, formatIssues(issues)).toEqual([]);
    });
  }
});
