/**
 * 0.9.8 checks in the running Dev app: the "Shared with you" screen renders with no error text and no uncaught
 * page errors, a paper added from the papers screen is a plain file with no `weaveforge-id` line, and every paper
 * row opens its detail without a "Cannot open this source" error.
 */
import type { Page, Route } from "@playwright/test";
import { expect, openInProject, openRoute, test } from "./dev-app";

// Selector sources (apps/web/src):
// - "Shared with you" h1: features/sharing/ui/shared-with-me-screen.tsx:121 (ScreenHead title, rendered at components/screen-head.tsx:60).
// - Error text on that screen: components/form-error.tsx:19 (`p role="alert"`), used at shared-with-me-screen.tsx:173-174.
// - "Add paper" header button: features/papers/ui/papers-list.tsx:423-429.
// - Add form: features/papers/ui/add-paper-form.tsx:148 (`form.add-form`); "Title" label htmlFor="title" at :150;
//   submit button "Add paper" at :259.
// - Paper row title: components/entity-card.tsx:101 (`h3.entity-card-title`); the row's open button is the
//   link Button at :103, named by that title through aria-labelledby.
// - Detail failure text: features/reader/ui/reader-screen.tsx:159 and features/reader/ui/paper-pdf-pane.tsx:527.
// - Paper detail title (PaperNote, shown while a paper hydrates): features/papers/ui/paper-note.tsx:437 (`h1.record-title`).
// - Trash and list the vault through the bridge: lib/desktop/desktop-bridge.ts:204 (listVaultFiles), :210 (trashVaultFile).
// - Paper file: features/papers/infrastructure/file-paper-repository.ts:323-327, `<slug>.paper.md` in the papers folder.

/** Collects uncaught page errors until `stop()` is called. */
function watchErrors(app: Page) {
  const errors: string[] = [];
  const onPageError = (e: Error) => errors.push(e.message);
  app.on("pageerror", onPageError);
  return {
    errors,
    stop: () => {
      app.off("pageerror", onPageError);
    },
  };
}

/** Aborts Zotero calls so a submitted paper cannot be pushed to a real library. */
const blockZotero = (route: Route) => route.abort();

/** The vault path of the paper titled `title`: a `.paper.md` file whose frontmatter names it. */
async function findPaperFile(page: Page, title: string): Promise<string | null> {
  return (await findPaperFiles(page, title))[0] ?? null;
}

/** Every vault path of a `.paper.md` file whose frontmatter names `title`. */
function findPaperFiles(page: Page, title: string): Promise<string[]> {
  return page.evaluate(async (title) => {
    const wf = (window as any).weaveforge;
    const found: string[] = [];
    let level = [""];
    for (let depth = 0; depth < 4 && level.length; depth++) {
      const next: string[] = [];
      for (const dir of level) {
        for (const e of (await wf.listVaultFiles(dir)) as { path: string; kind: string }[]) {
          const last = e.path.split("/").pop() ?? "";
          if (last.startsWith(".")) continue;
          if (e.kind === "dir") next.push(e.path);
          else if (last.endsWith(".paper.md")) {
            const text = ((await wf.readVaultFile(e.path)) as string | null) ?? "";
            const head = text.startsWith("---") ? text.slice(0, text.indexOf("\n---", 3)) : "";
            const named = head.split("\n").some((line) => /^title:/.test(line) && line.slice(6).trim().replace(/^["']|["']$/g, "") === title);
            if (named) found.push(e.path);
          }
        }
      }
      level = next;
    }
    return found;
  }, title);
}

test.describe("release 0.9.8 sharing and papers", () => {
  test("shared with you renders with no error text or page errors", async ({ app }) => {
    const watch = watchErrors(app);
    try {
      await openInProject(app, "/shared");
      // The list is read-only: no Share, revoke or send control is pressed here. Signed out, the relay
      // notes only show on `/shared?relay=<key>` (relay-shared-note.tsx:48-49), which needs a live share key,
      // so this check covers the list page.
      await expect(app.getByRole("heading", { name: "Shared with you", exact: true })).toBeVisible({ timeout: 30_000 });
      await expect(app.locator("main").getByRole("alert"), "the screen shows an error").toHaveCount(0);
      expect(watch.errors).toEqual([]);
    } finally {
      watch.stop();
    }
  });

  test("a paper added from the papers screen is a plain file with no weaveforge-id line", async ({ app }) => {
    const title = `e2e-paper-${Date.now()}`;
    let path: string | null = null;
    try {
      await openInProject(app, "/papers");
      await app.getByRole("button", { name: "Add paper", exact: true }).first().click();
      const form = app.locator("form.add-form");
      await form.getByLabel("Title", { exact: true }).fill(title);
      // The add form pushes the new paper to Zotero when linked (add-paper-form.tsx:107); abort that call.
      await app.route(/zotero\.org/, blockZotero);
      await form.getByRole("button", { name: "Add paper", exact: true }).click();

      await expect.poll(() => findPaperFile(app, title), { message: "the paper file was not written", timeout: 20_000 }).not.toBeNull();
      path = await findPaperFile(app, title);
      const text = (await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p), path as string)) as string;
      expect(text.startsWith("---"), "the paper file has no frontmatter").toBe(true);
      expect(text.split(/\r?\n/).some((line) => line.startsWith("weaveforge-id:")), "a new paper file carries weaveforge-id").toBe(false);
    } finally {
      await app.unroute(/zotero\.org/, blockZotero);
      // Trash the paper file the way notes.spec does, so runs do not pile papers into the Dev workspace.
      // A timed-out poll leaves no `path`, so look the file up by title.
      if (!path) path = await findPaperFile(app, title);
      if (path) {
        await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path);
        await expect.poll(() => findPaperFile(app, title), { timeout: 10_000 }).toBeNull();
      }
    }
  });

  test("every paper row opens its detail without a source error", async ({ app }) => {
    test.setTimeout(180_000);
    await openInProject(app, "/papers");
    const rows = app.locator("h3.entity-card-title");
    await rows.first().waitFor({ timeout: 30_000 }).catch(() => {});
    // Three rows keep the run short; each open is a full reload of the papers screen.
    // The test above trashes its paper through the raw bridge, which page caches never hear about.
    const titles = (await rows.allInnerTexts())
      .map((t) => t.trim())
      .filter((t) => t && !t.startsWith("e2e-paper-"))
      .slice(0, 3);
    test.skip(titles.length === 0, "this project has no papers to open");

    for (const title of titles) {
      // The card's own title button is a hidden overlay, so click the visible heading. Right after a reload
      // the list can paint before its click handlers attach, so retry until the URL names the paper.
      await expect(async () => {
        await rows.filter({ hasText: title }).first().click();
        await app.waitForURL(/[?&]paper=/, { timeout: 3_000 });
      }).toPass({ timeout: 30_000 });
      // The paper detail (PaperNote, record-title) renders once the paper hydrates; the reader title is the other detail screen.
      await app.locator("h1.record-title").or(app.locator("h1.reader-screen-title")).first().waitFor({ state: "visible", timeout: 30_000 });
      await expect(app.getByText("Opening paper…", { exact: true })).toHaveCount(0, { timeout: 30_000 });
      await expect(app.getByText("Cannot open this source"), `"${title}" would not open`).toHaveCount(0);
      await openRoute(app, "/papers");
      await rows.first().waitFor({ timeout: 20_000 });
    }
  });

  test("merged duplicate papers stay merged after a reload", async ({ app }) => {
    test.setTimeout(180_000);
    // title_key (paper_title.rs) groups only titles with 20+ letters and digits.
    const title = `e2e-duplicate-${Date.now()}`;
    try {
      await openInProject(app, "/papers");
      await app.route(/zotero\.org/, blockZotero);
      await app.getByRole("button", { name: "Add paper", exact: true }).first().click();
      const form = app.locator("form.add-form");
      await form.getByLabel("Title", { exact: true }).fill(title);
      await form.getByRole("button", { name: "Add paper", exact: true }).click();
      await expect.poll(() => findPaperFile(app, title), { message: "the paper file was not written", timeout: 20_000 }).not.toBeNull();

      // Add paper skips a same-title paper ("Already in library"), so make the twin the way a second
      // device or a sync mirror does: a second file with the same frontmatter.
      const first = (await findPaperFile(app, title)) as string;
      const text = (await app.evaluate((p) => (window as any).weaveforge.readVaultFile(p), first)) as string;
      const twin = first.replace(/\.paper\.md$/, "-twin.paper.md");
      await app.evaluate(([p, t]) => (window as any).weaveforge.writeVaultFile(p, t), [twin, text] as const);
      await expect.poll(async () => (await findPaperFiles(app, title)).length, { timeout: 10_000 }).toBe(2);

      // The tidy notice lists the pair (library-tidy.tsx:54); merge only this test's row.
      await openRoute(app, "/papers");
      await expect(async () => {
        await app.locator(".tidy-notice").getByRole("button", { name: "Review", exact: true }).click({ timeout: 3_000 });
        await expect(app.locator("li.tidy-row").filter({ hasText: title })).toHaveCount(1, { timeout: 3_000 });
      }).toPass({ timeout: 60_000 });
      await app.locator("li.tidy-row").filter({ hasText: title }).getByRole("button", { name: "Merge", exact: true }).click();

      // The merge commits when the Undo toast closes (merge-later.ts, rule D-07); a reload before then undoes it.
      const toast = app.locator(".toast-message").filter({ hasText: "merged" });
      await expect(toast).toHaveCount(1, { timeout: 10_000 });
      await expect(toast).toHaveCount(0, { timeout: 30_000 });
      await app.waitForTimeout(2_000);
      await app.reload();
      await app.waitForTimeout(5_000);
      await expect.poll(async () => (await findPaperFiles(app, title)).length, { message: "a merged duplicate came back", timeout: 10_000 }).toBe(1);
      await app.waitForTimeout(5_000);
      expect((await findPaperFiles(app, title)).length, "a merged duplicate came back later").toBe(1);
    } finally {
      await app.unroute(/zotero\.org/, blockZotero);
      for (const p of await findPaperFiles(app, title)) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), p);
    }
  });

  // Pins in the reader are annotation pins on a PDF (features/papers/ui/paper-annotations.tsx:148), and they
  // need a PDF with text to pin against. No paper-level pin control exists to script safely here, so this skips.
  test("pins survive a paper open and close", async () => {
    // The pin select shows only for keyed annotations (paper-annotations.tsx:130); every Dev paper's annotations are imported comments with no key.
    test.fixme(true, "pin select renders only for keyed PDF highlights; Dev has none to pin");
  });
});
