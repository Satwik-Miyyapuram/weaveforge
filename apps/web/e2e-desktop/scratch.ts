/** Scratch-project helpers shared by the explorer specs: each spec writes only inside its own throwaway project. */
import type { Browser, Page } from "@playwright/test";
import { expect, openProjectsScreen, waitForProject } from "./dev-app";

/** Makes a project from the projects screen and waits until it is the open one. */
export async function createProject(app: Page, name: string): Promise<void> {
  await openProjectsScreen(app);
  await app.getByRole("button", { name: "New project", exact: true }).first().click();
  await app.getByLabel("Name", { exact: true }).fill(name);
  await app.getByRole("button", { name: "Create project", exact: true }).click();
  await waitForProject(app, name);
}

/** Opens the explorer if it is collapsed, then waits for the tree. */
export async function showExplorer(app: Page): Promise<void> {
  const show = app.getByRole("button", { name: "Show explorer", exact: true });
  const create = app.getByRole("button", { name: "New note", exact: true });
  await show.or(create).first().waitFor({ timeout: 30_000 });
  if (await show.isVisible()) await show.click();
  await expect(app.getByRole("tree")).toBeVisible({ timeout: 15_000 });
}

/** Creates a note from the explorer header; the name box commits on Enter. */
export async function newNote(app: Page, name: string): Promise<void> {
  await app.getByRole("button", { name: "New note", exact: true }).click();
  const input = app.locator("input.explorer-inline-title");
  await input.fill(name);
  await input.press("Enter");
  await expect(app.getByRole("treeitem").filter({ hasText: name }).first()).toBeVisible({ timeout: 15_000 });
}

/** The Dev page, for hooks that only get the worker's browser. */
export function devPage(dev: Browser): Page | undefined {
  for (const context of dev.contexts()) {
    const found = context.pages().find((p) => new URL(p.url()).origin === "https://app.localhost");
    if (found) return found;
  }
  return undefined;
}

/** Returns the vault path of the first text file whose content holds the marker; papers/ is skipped unless asked for. */
export function findFileWith(page: Page, marker: string, papers = false): Promise<string | null> {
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

/** The open card menu; the app menubar also has an "Edit" item. */
export function cardMenu(page: Page) {
  return page.getByRole("dialog", { name: /^More actions for / });
}

/** Click a header create button; mock B's + buttons open a menu whose item of the same name opens the form. */
export async function openCreate(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).first().click();
  const item = page.getByRole("menuitem", { name, exact: true }).first();
  if (await item.waitFor({ state: "visible", timeout: 2_000 }).then(() => true, () => false)) await item.click();
}

/** Screens whose cards can hide behind another view; the view a past run picked persists. */
const CARD_VIEWS: Record<string, string> = { "/papers": "Papers layout", "/experiments": "Experiments view" };

/** Switch a screen to its Cards view; the returned function puts the old view back. */
export async function showCards(page: Page, route: string): Promise<() => Promise<void>> {
  const name = CARD_VIEWS[route];
  if (!name) return async () => {};
  const tabs = page.getByRole("tablist", { name }).getByRole("tab");
  const was = await tabs.evaluateAll((ts) => ts.findIndex((t) => t.getAttribute("aria-selected") === "true"));
  await page.getByRole("tablist", { name }).getByRole("tab", { name: "Cards", exact: true }).click();
  return async () => {
    if (was >= 0) await tabs.nth(was).click();
  };
}
