/** Create flows in the running Dev app: each New… form writes a file, the item shows, and it survives a reload. */
import type { Page } from "@playwright/test";
import { expect, openInProject, test } from "./dev-app";

// Selectors, all found in apps/web/src:
// - "New entry" (features/logbook/ui/logbook-screen.tsx), AddLogEntryForm body is a MarkdownField labelled "What did you do?".
// - "New milestone" (features/plan/ui/plan-screen.tsx), MilestoneForm field "Milestone".
// - "New experiment" (features/experiments/ui/experiments-screen.tsx), AddExperimentForm field "Name".
// - "New list" (features/reading-lists/ui/lists-screen.tsx), AddListForm field "List name".
// Every form submits with "Create"; the log form shows "Create new entry" instead when today has an entry,
// which the test uses so it never appends to an existing entry.

/** Returns the vault path of the first text file (outside papers/) whose content holds the marker. */
function findFileWith(page: Page, marker: string): Promise<string | null> {
  return page.evaluate(async (marker) => {
    const wf = (window as any).weaveforge;
    let level = [""];
    for (let depth = 0; depth < 6 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          const last = e.path.split("/").pop() ?? "";
          if (last.startsWith(".") || last === "papers") continue;
          if (e.kind === "dir") next.push(e.path);
          else if (/\.(md|json|base)$/.test(last)) {
            const text = ((await wf.readVaultFile(e.path)) as string | null) ?? "";
            if (text.includes(marker)) return e.path;
          }
        }
      }
      level = next;
    }
    return null;
  }, marker);
}

type Flow = { route: string; open: string; fill: (page: Page, name: string) => Promise<void> };

const FLOWS: Flow[] = [
  {
    route: "/log",
    open: "New entry",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.locator(".log-body-editor .cm-content, .log-body-editor textarea").first().click();
      await page.keyboard.type(name);
      const fresh = dialog.getByRole("button", { name: "Create new entry", exact: true });
      await (await fresh.isVisible() ? fresh : dialog.getByRole("button", { name: "Create", exact: true })).click();
    },
  },
  {
    route: "/plan",
    open: "New milestone",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Milestone", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
    },
  },
  {
    route: "/experiments",
    open: "New experiment",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Name", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
    },
  },
  {
    route: "/lists",
    open: "New list",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("List name", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
    },
  },
];

test.describe("create flows", () => {
  for (const flow of FLOWS) {
    test(`${flow.route}: a new item is written to disk and survives reload`, async ({ app }) => {
      const name = `e2e-create-${flow.route.slice(1)}-${Date.now()}`;
      await openInProject(app, flow.route);
      await app.getByRole("button", { name: flow.open, exact: true }).first().click();
      await flow.fill(app, name);

      await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 15_000 });
      await expect(app.getByText(name).first(), "new item is listed").toBeVisible({ timeout: 15_000 });
      await expect.poll(() => findFileWith(app, name), { timeout: 15_000, message: "file on disk" }).not.toBeNull();
      const path = (await findFileWith(app, name)) as string;

      await app.reload();
      await expect(app.getByText(name).first(), "item still listed after reload").toBeVisible({ timeout: 30_000 });

      // Trash the file so runs do not pile items into the Dev workspace.
      await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path);
      await expect.poll(() => findFileWith(app, name), { timeout: 10_000 }).toBeNull();
    });
  }
});
