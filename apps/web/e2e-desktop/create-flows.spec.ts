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

/** Returns the vault path of the first text file whose content holds the marker; papers/ is skipped unless asked for. */
function findFileWith(page: Page, marker: string, papers = false): Promise<string | null> {
  return page.evaluate(async ([marker, papers]) => {
    const wf = (window as any).weaveforge;
    let level = [""];
    for (let depth = 0; depth < 6 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          const last = e.path.split("/").pop() ?? "";
          if (last.startsWith(".") || (last === "papers" && !papers)) continue;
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
  }, [marker, papers] as const);
}

/** Returns the paper files in the project's papers/ folder that link the given file stem. */
function papersLinking(page: Page, project: string, stem: string): Promise<string[]> {
  return page.evaluate(async ([dir, stem]) => {
    const wf = (window as any).weaveforge;
    const hits: string[] = [];
    for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
      if (!e.path.endsWith(".paper.md")) continue;
      if ((((await wf.readVaultFile(e.path)) as string | null) ?? "").includes(`[[${stem}`)) hits.push(e.path);
    }
    return hits;
  }, [`${project}/papers`, stem]);
}

/** The open card menu; the app menubar also has an "Edit" item. */
function cardMenu(page: Page) {
  return page.getByRole("dialog", { name: /^More actions for / });
}

type Flow = {
  route: string;
  open: string;
  deleteLabel: string;
  /** The item's file sits in papers/, which findFileWith skips by default. */
  papers?: boolean;
  fill: (page: Page, name: string) => Promise<void>;
};

const FLOWS: Flow[] = [
  {
    route: "/log",
    deleteLabel: "Delete log entry",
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
    deleteLabel: "Delete milestone",
    open: "New milestone",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Milestone", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
    },
  },
  {
    route: "/experiments",
    deleteLabel: "Delete experiment",
    open: "New experiment",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Name", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
    },
  },
  {
    route: "/papers",
    deleteLabel: "Delete paper",
    open: "Add paper",
    papers: true,
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Title", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Add paper", exact: true }).click();
    },
  },
  {
    route: "/report",
    deleteLabel: "Delete section",
    open: "New section",
    fill: async (page, name) => {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Section title", { exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create", exact: true }).click();
    },
  },
  {
    route: "/lists",
    deleteLabel: "Delete list",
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
    test(`${flow.route}: a new item is written, survives reload, and deletes for good`, async ({ app }) => {
      const name = `e2e-create-${flow.route.slice(1)}-${Date.now()}`;
      await openInProject(app, flow.route);
      await app.getByRole("button", { name: flow.open, exact: true }).first().click();
      await flow.fill(app, name);

      let listLink: { project: string; stem: string } | null = null;
      let restoreList = false;
      try {
        await expect(app.getByRole("dialog")).toHaveCount(0, { timeout: 15_000 });
        await expect(app.getByText(name).first(), "new item is listed").toBeVisible({ timeout: 15_000 });
        await expect.poll(() => findFileWith(app, name, flow.papers), { timeout: 15_000, message: "file on disk" }).not.toBeNull();

        await app.reload();
        await expect(app.getByText(name).first(), "item still listed after reload").toBeVisible({ timeout: 30_000 });

        if (flow.route === "/plan") {
          // Edit from the card menu (features/plan/ui/milestone-card.tsx) saves to the same file.
          await app.getByRole("button", { name: new RegExp(`More actions for .*${name}`) }).first().click();
          await cardMenu(app).getByRole("menuitem", { name: "Edit", exact: true }).click();
          await app.getByLabel("Milestone", { exact: true }).fill(`${name} edited`);
          await app.getByRole("button", { name: "Save", exact: true }).click();
          await expect.poll(() => findFileWith(app, `${name} edited`), { timeout: 15_000, message: "edit on disk" }).not.toBeNull();
          await app.reload();
          await expect(app.getByText(`${name} edited`).first(), "edit survives reload").toBeVisible({ timeout: 30_000 });
        }
        if (flow.route === "/lists") {
          // "+ Add a paper or note" (features/reading-lists/ui/list-node.tsx) adds a paper to the list.
          const node = () => app.locator("li.list-node").filter({ hasText: name }).first();
          await node().getByRole("button", { name: "+ Add a paper or note" }).click();
          await node().getByRole("combobox").click();
          const option = app.getByRole("listbox").getByRole("option").filter({ hasNotText: "Choose a paper or note" }).first();
          const title = ((await option.textContent()) ?? "").trim();
          await option.click();
          await node().getByRole("button", { name: "Add", exact: true }).click();
          await expect(node().getByText(title, { exact: true }), "paper listed").toBeVisible({ timeout: 15_000 });
          // Membership is stored on the paper (lists: ["[[<list>.list]]"], backend/providers/files/file-reading-list-repo.ts).
          const path = (await findFileWith(app, name)) as string;
          listLink = { project: path.split("/")[0], stem: path.split("/").pop()!.replace(/\.md$/, "") };
          await expect.poll(() => papersLinking(app, listLink!.project, listLink!.stem), { timeout: 15_000, message: "paper links the list" }).toHaveLength(1);
          await app.reload();
          await expect(node().getByText(title, { exact: true }), "paper still listed after reload").toBeVisible({ timeout: 30_000 });
        }
        if (flow.route === "/experiments") {
          // The card's "Run status" pill (features/experiments/ui/experiment-card.tsx) writes the file.
          const status = () => app.locator(".exp-item").filter({ hasText: name }).getByLabel("Run status");
          await status().click();
          await app.getByRole("option", { name: "Running", exact: true }).click();
          const path = (await findFileWith(app, name)) as string;
          await expect
            .poll(() => app.evaluate((p) => (window as any).weaveforge.readVaultFile(p), path), { timeout: 15_000, message: "status on disk" })
            .toMatch(/running/);
          await app.reload();
          await expect(status(), "status survives reload").toHaveAttribute("data-status", "running", { timeout: 30_000 });
        }

        if (flow.route === "/papers") {
          // List rows have no delete (features/papers/ui/papers-table.tsx); the cards' menu does.
          const layout = app.getByRole("tablist", { name: "Papers layout" });
          const list = layout.getByRole("tab", { name: "List" });
          restoreList = (await list.getAttribute("aria-selected")) === "true";
          await layout.getByRole("tab", { name: "Cards" }).click();
        }

        // Delete through the card's menu (components/entity-card-menu.tsx); the delete
        // commits when its undo toast closes (lib/toast/index.ts removeLater).
        await app.getByRole("button", { name: new RegExp(`More actions for .*${name}`) }).first().click();
        await cardMenu(app).getByRole("menuitem", { name: flow.deleteLabel, exact: true }).click();
        // The log toast says only "Log entry deleted", so take the newest undo toast.
        await app.locator(".toast").filter({ has: app.getByRole("button", { name: "Undo" }) }).last().getByRole("button", { name: "Dismiss" }).click();
        await expect.poll(() => findFileWith(app, name, flow.papers), { timeout: 15_000, message: "file removed" }).toBeNull();
        await app.reload();
        await app.waitForTimeout(3_000);
        await expect(app.getByText(name), "deleted item stays gone after reload").toHaveCount(0);
        // Deleting a list must not leave its link on the paper.
        if (listLink) expect(await papersLinking(app, listLink.project, listLink.stem), "paper still links the deleted list").toEqual([]);
      } finally {
        // Put the papers layout back the way the Dev user left it.
        if (restoreList) await app.getByRole("tablist", { name: "Papers layout" }).getByRole("tab", { name: "List" }).click();
        // A failed delete still must not leave the item in the Dev workspace.
        const left = await findFileWith(app, name, flow.papers);
        if (left) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), left);
        // Nor a link to the list on the paper it was given.
        for (const paper of listLink ? await papersLinking(app, listLink.project, listLink.stem) : []) {
          await app.evaluate(async ([p, link]) => {
            const wf = (window as any).weaveforge;
            const text = (await wf.readVaultFile(p)) as string;
            await wf.writeVaultFile(p, text.replace(`lists: [${link}]\n`, "").replace(`, ${link}`, "").replace(`${link}, `, ""));
          }, [paper, `"[[${listLink!.stem}]]"`]);
        }
      }
    });
  }
});
