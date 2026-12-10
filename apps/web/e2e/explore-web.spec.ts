import { expect, test, type Page } from "@playwright/test";
import { formatIssues, scanPage, type Issue } from "../e2e-desktop/sweep-checks";
import { e2eEnabled } from "./helpers/env.js";

/**
 * The browser build, signed in as test user A, whose account has no GitHub repo connected.
 * In a browser the files live in the user's GitHub repo, so every screen but the shared ones sits behind
 * a Connect GitHub gate with no Skip. This walks that gate at desktop and phone width, the device-code
 * flow up to the code (never past it: no GitHub sign-in happens), and the shared screens the gate skips.
 */

const ROUTES = ["/dashboard", "/notes", "/papers", "/reader", "/lists", "/log", "/plan", "/experiments", "/report", "/graph", "/wiki", "/git", "/settings", "/supervision", "/org", "/ai-review"];
// The shared screens, account recovery and the public pitch return before the gate is mounted.
const SKIPPED = ["/shared", "/link", "/recover", "/reset-password", "/pitch"];
const PHONE = { width: 390, height: 844 };

test.skip(!e2eEnabled(), "needs the test account env");

/** GitHub's own pages open in a new tab; none may load, so nothing is ever signed in or authorised. */
async function blockGithub(page: Page) {
  await page.context().route(/^https:\/\/github\.com\//, (route) => route.abort());
  page.context().on("page", (tab) => void tab.close().catch(() => undefined));
}

const gate = (page: Page) => page.getByRole("dialog", { name: "Connect GitHub" });

async function scanAt(page: Page, route: string, size: { width: number; height: number }, label: string): Promise<Issue[]> {
  await page.setViewportSize(size);
  await page.goto(route);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  return scanPage(page, `${label} ${route}`);
}

test.describe("web explorer", () => {
  test.beforeEach(async ({ page }) => blockGithub(page));

  test("every screen sits behind the Connect GitHub gate, which Escape and an outside click cannot close", async ({ page }) => {
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(gate(page), route).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press("Escape");
      await expect(gate(page), `${route} after Escape`).toBeVisible();
      await page.mouse.click(5, 5);
      await expect(gate(page), `${route} after an outside click`).toBeVisible();
      await expect(gate(page).getByRole("button", { name: /skip/i })).toHaveCount(0);
    }
  });

  test("the shared, recovery and pitch screens open without the gate", async ({ page }) => {
    for (const route of SKIPPED) {
      await page.goto(route);
      await page.waitForLoadState("networkidle").catch(() => undefined);
      await expect(gate(page), route).toHaveCount(0);
    }
  });

  test("a share link with no code, or a code that opens nothing, says so and offers Go home", async ({ page }) => {
    for (const [url, title] of [["/link", "This link is incomplete"], ["/link?t=not-a-real-code", "This link didn't open"]] as const) {
      await page.goto(url);
      const screen = page.getByTestId("link-redeem");
      await expect(screen.getByRole("heading", { name: title }), url).toBeVisible({ timeout: 30_000 });
      await expect(screen.getByRole("link", { name: "Go home" })).toBeVisible();
      await expect(gate(page)).toHaveCount(0);
    }
  });

  test("every screen, the gate over it and the shared screens fit at desktop and phone width", async ({ page }) => {
    const found: Issue[] = [];
    for (const [label, size] of [["desktop", { width: 1280, height: 800 }], ["phone", PHONE]] as const) {
      for (const route of [...ROUTES, ...SKIPPED]) found.push(...(await scanAt(page, route, size, label)));
      // The gate's own box must fit the phone screen, buttons included.
      await page.goto("/notes");
      const box = await gate(page).boundingBox();
      if (box && box.x + box.width > size.width + 1) found.push({ where: `${label} gate`, kind: "dialog-overflow-x", detail: `${Math.round(box.x + box.width)}/${size.width}` });
    }
    expect(found, formatIssues(found)).toEqual([]);
  });

  test("Connect GitHub shows a device code, and Cancel goes back to the button", async ({ page }) => {
    await page.goto("/notes");
    const connect = gate(page).getByRole("button", { name: "Connect GitHub" });
    await connect.click();
    const code = gate(page).locator(".github-code");
    await expect(code).toBeVisible({ timeout: 30_000 });
    await expect(code).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await gate(page).getByRole("button", { name: "Cancel" }).click();
    await expect(code).toHaveCount(0);
    await expect(connect).toBeEnabled();
    await expect(gate(page).locator(".form-error, [role=alert]")).toHaveCount(0);
  });

  test("a double click on Connect GitHub asks for one code, not two", async ({ page }) => {
    let asks = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && /device|github/i.test(new URL(req.url()).pathname)) asks++;
    });
    await page.goto("/notes");
    await gate(page).getByRole("button", { name: "Connect GitHub" }).dblclick();
    await expect(gate(page).locator(".github-code")).toBeVisible({ timeout: 30_000 });
    expect(asks).toBe(1);
    await gate(page).getByRole("button", { name: "Cancel" }).click();
  });

  test("leaving the page mid-wait and coming back starts clean", async ({ page }) => {
    await page.goto("/notes");
    await gate(page).getByRole("button", { name: "Connect GitHub" }).click();
    await expect(gate(page).locator(".github-code")).toBeVisible({ timeout: 30_000 });
    await page.goto("/shared");
    await page.goto("/notes");
    await expect(gate(page).getByRole("button", { name: "Connect GitHub" })).toBeEnabled({ timeout: 30_000 });
    await expect(gate(page).locator(".github-code")).toHaveCount(0);
  });
});
