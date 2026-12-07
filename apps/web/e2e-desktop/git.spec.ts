/** Git screen in the running Dev app: sync, branch switch and branch tracking work without an error. */
import type { Page } from "@playwright/test";
import { expect, openInProject, test } from "./dev-app";

// Selectors, all found in apps/web/src/features/sync/ui/git-screen.tsx:
// "Sync now", aside "Branches" with one button per branch, "Track <branch> as experiment";
// errors show as p.muted, notices as p[role=status].

/** Experiment files whose content holds the marker (features keep experiments under <project>/experiments). */
function experimentsWith(page: Page, marker: string): Promise<string[]> {
  return page.evaluate(async (marker) => {
    const wf = (window as any).weaveforge;
    const hits: string[] = [];
    for (const p of (await wf.listVaultFiles("")) as { path: string; kind: string }[]) {
      if (p.kind !== "dir" || p.path.split("/").pop()!.startsWith(".")) continue;
      for (const e of (await wf.listVaultFiles(`${p.path}/experiments`).catch(() => [])) as { path: string; kind: string }[]) {
        if (e.kind === "file" && (((await wf.readVaultFile(e.path)) as string | null) ?? "").includes(marker)) hits.push(e.path);
      }
    }
    return hits;
  }, marker);
}

test.describe("git", () => {
  test.beforeEach(async ({ app }) => {
    await openInProject(app, "/git");
    const empty = app.getByRole("heading", { name: "No repository connected" });
    await expect(empty.or(app.getByRole("button", { name: "Sync now", exact: true }))).toBeVisible({ timeout: 30_000 });
    test.skip(await empty.isVisible(), "Dev has no repository connected");
  });

  test("Sync now and a branch switch list commits without an error", async ({ app }) => {
    const sync = app.getByRole("button", { name: "Sync now", exact: true });
    await sync.click();
    await expect(sync).toBeEnabled({ timeout: 30_000 });
    await expect(app.locator(".commit-item").first(), "commits listed").toBeVisible();
    await expect(app.locator(".git-screen > p.muted"), "sync error").toHaveCount(0);

    const branches = app.getByRole("complementary", { name: "Branches" }).locator(".git-branch-name");
    test.skip((await branches.count()) < 2, "only one branch");
    const name = ((await branches.nth(1).textContent()) ?? "").trim();
    await branches.nth(1).click();
    await expect(app.getByRole("button", { name: `Track ${name} as experiment`, exact: true }), "branch switched").toBeVisible({ timeout: 30_000 });
    await expect(sync).toBeEnabled({ timeout: 30_000 });
    await expect(app.locator(".git-screen > p.muted"), "branch switch error").toHaveCount(0);
  });

  test("tracking a branch says so as a notice, not an error, and writes the experiment", async ({ app }) => {
    const button = app.getByRole("button", { name: /^Track .+ as experiment$/ });
    const branch = ((await button.textContent()) ?? "").replace(/^Track | as experiment$/g, "");
    const before = await experimentsWith(app, `branch: ${branch}`);
    try {
      await button.click();
      await expect(app.getByRole("status").filter({ hasText: `Tracked branch “${branch}” as an experiment.` })).toBeVisible({ timeout: 15_000 });
      await expect(app.locator(".git-screen > p.muted:not([role=status])"), "error line").toHaveCount(0);
      await expect.poll(async () => (await experimentsWith(app, `branch: ${branch}`)).length, { timeout: 15_000 }).toBe(before.length + 1);
    } finally {
      // Remove only the experiment this test added.
      for (const p of await experimentsWith(app, `branch: ${branch}`)) {
        if (!before.includes(p)) await app.evaluate((x) => (window as any).weaveforge.trashVaultFile(x), p);
      }
    }
  });
});
