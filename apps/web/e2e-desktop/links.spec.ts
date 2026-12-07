/** Entry links in the running Dev app: share links and the legacy recovery route land somewhere useful. */
import { expect, openRoute, test } from "./dev-app";

// Screens, all found in apps/web/src:
// - /link: features/sharing/ui/link-redeem-screen.tsx, data-testid="link-redeem"; no token says "This link is incomplete",
//   a failed redemption says "This link didn't open". A made-up token only reads; nothing is redeemed or written.
// - /recover: components/email-recovery-screen.tsx bounces to /dashboard.

test.describe("links", () => {
  test("a share link without a code says it is incomplete and offers home", async ({ app }) => {
    await openRoute(app, "/link");
    const screen = app.getByTestId("link-redeem");
    await expect(screen.getByText("This link is incomplete")).toBeVisible({ timeout: 15_000 });
    await screen.getByRole("link", { name: "Go home" }).click();
    await expect(app).not.toHaveURL(/\/link\/?/, { timeout: 15_000 });
  });

  test("a share link with an unknown code fails with a message, not a spinner", async ({ app }) => {
    await openRoute(app, `/link?t=e2e-not-a-real-token-${Date.now()}`);
    const screen = app.getByTestId("link-redeem");
    await expect(screen.getByText("This link didn't open")).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByText("Opening shared item…")).toHaveCount(0);
  });

  test("a password reset with mismatched entries stops before the server", async ({ app }) => {
    // components/password-reset-screen.tsx: signed in shows the form; mismatch is caught before updatePassword.
    await openRoute(app, "/reset-password");
    const form = app.getByRole("heading", { name: "Choose a new password" });
    await expect(form.or(app.getByRole("heading", { name: "Reset link unavailable" }))).toBeVisible({ timeout: 15_000 });
    test.skip(!(await form.isVisible()), "not signed in in Dev; the form is not shown");
    await app.getByLabel("New password", { exact: true }).fill("e2e-mismatch-a");
    await app.getByLabel("Retype new password", { exact: true }).fill("e2e-mismatch-b");
    await app.getByRole("button", { name: "Set new password", exact: true }).click();
    await expect(app.getByText("The passwords do not match.")).toBeVisible();
    await expect(app.getByRole("heading", { name: "Password changed" })).toHaveCount(0);
  });

  test("the legacy recovery route goes to the dashboard", async ({ app }) => {
    await openRoute(app, "/recover");
    await expect(app).toHaveURL(/\/dashboard\/?$/, { timeout: 15_000 });
  });
});
