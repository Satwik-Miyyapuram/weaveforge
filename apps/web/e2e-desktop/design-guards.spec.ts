/**
 * G5 (targets) and G6 (overflow) on the real screens (design D20, R9), in the
 * running Dev app: at the design audit's two widths, the narrow one under a
 * finger. A hit names the element; there is no allowance to stay under.
 *
 * This runs here, not in a browser: a browser keeps every signed-in screen
 * behind the Connect GitHub gate, which a test cannot pass.
 */
import type { CDPSession } from "@playwright/test";
import { clippedText, sidewaysScroll, smallTargets } from "../e2e/helpers/design-guards";
import { expect, openInProject, openRoute, test } from "./dev-app";

const ROUTES = ["/dashboard", "/log", "/papers", "/notes", "/experiments", "/plan", "/lists", "/settings", "/git", "/report"];

const WIDTHS = [
  { name: "960 mouse", metrics: { width: 960, height: 1440, deviceScaleFactor: 1, mobile: false }, touch: false },
  { name: "420 finger", metrics: { width: 420, height: 880, deviceScaleFactor: 2, mobile: true }, touch: true },
];

for (const width of WIDTHS) {
  test.describe.serial(`design guards at ${width.name}`, () => {
    let cdp: CDPSession;

    test.beforeEach(async ({ app }) => {
      // openInProject uses the sidebar, so it runs at desktop size first.
      await openInProject(app, "/dashboard");
      cdp = await app.context().newCDPSession(app);
      await cdp.send("Emulation.setDeviceMetricsOverride", width.metrics);
      if (width.touch) await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await expect.poll(() => app.evaluate(() => innerWidth)).toBe(width.metrics.width);
    });

    test.afterEach(async () => {
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => undefined);
      await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    });

    for (const route of ROUTES) {
      test(`${route}: targets, clipped text, sideways scroll`, async ({ app }) => {
        await openRoute(app, route);
        await expect(app.locator(".layout.has-nav")).toBeVisible({ timeout: 30_000 });
        // Let the route's data land so the guards see the full screen, not its skeleton.
        await app.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
        await app.waitForTimeout(500);
        expect(await smallTargets(app), "pressable things under their size").toEqual([]);
        expect(await clippedText(app), "text cut off without an ellipsis").toEqual([]);
        expect(await sidewaysScroll(app), "page scrolls sideways by").toBe(0);
      });
    }
  });
}
