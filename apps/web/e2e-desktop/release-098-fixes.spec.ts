/**
 * 0.9.8 fixes in the running Dev app: the workspace file tree shows fast after a reload, the privacy notice stays
 * dismissed, and opening a paper URL never says "Cannot open this source".
 */
import { expect, openInProject, test } from "./dev-app";

// Already covered by other specs, so not repeated here:
// - "Typing in a note makes no conflict copy and no reload": notes.spec.ts, "typing with autosave keeps the text...".
// - "Renaming a project renames its folder": projects.spec.ts, "renaming a project moves its folder without a toast".

// Selectors, all found in apps/web/src (no test ids exist for these):
// - File tree: features/editor-workspace/ui/explorer-panel.tsx:491 (`ul` role="tree"), inside the nav at :437 (aria-label "Workspace").
// - Collapsed explorer: features/editor-workspace/ui/workspace-screen.tsx:714 (IconButton label "Show explorer").
// - Privacy modal: features/auth/ui/privacy-disclaimer-gate.tsx:127 (Modal, title PRIVACY_DISCLAIMER_TITLE);
//   the dialog role is components/modal.tsx:151, the title text features/legal/privacy-disclaimer.ts:3.
// - Paper cards: features/papers/ui/paper-card.tsx:82 (`.paper-card`); clicking one routes to /papers?paper=<id>
//   (features/papers/ui/papers-list.tsx:89-94, openPaperById).
// - Reader error heading: features/reader/ui/reader-screen.tsx:159 and features/reader/ui/paper-pdf-pane.tsx:527.
// - Source loader text: features/reader/ui/paper-pdf-pane.tsx:524 ("Resolving source…").

const OPEN_MS = Number(process.env.WF_E2E_OPEN_MS ?? 2000);
const PRIVACY_TITLE = "Privacy & data protection";

/** The file tree once it shows, or the Show explorer button when the explorer is collapsed. */
function explorerReady(app: import("@playwright/test").Page) {
  return app.getByRole("tree").or(app.getByRole("button", { name: "Show explorer", exact: true })).first();
}

test.describe("0.9.8 fixes", () => {
  // The workspace editor: its explorer holds the file tree.
  test.beforeEach(({ app }) => openInProject(app, "/workspace"));

  test("the file tree shows within the open budget after a reload", async ({ app }) => {
    // A collapsed explorer has no tree; expand it before timing so the test measures the open, not a click.
    const show = app.getByRole("button", { name: "Show explorer", exact: true });
    await explorerReady(app).waitFor({ timeout: 30_000 });
    if (await show.isVisible()) await show.click();
    await app.getByRole("tree").waitFor({ state: "visible", timeout: 30_000 });

    const started = Date.now();
    await app.reload({ waitUntil: "load" });
    await app.getByRole("tree").first().waitFor({ state: "visible", timeout: 30_000 });
    const ms = Date.now() - started;
    console.log(`workspace file tree visible ${ms} ms after reload (budget ${OPEN_MS} ms)`);

    // The 0.9.8 snapshot shows the tree in about 0.2 s; the budget leaves room for a slower machine.
    expect(ms).toBeLessThan(OPEN_MS);
  });

  test("the privacy notice does not show again after a reload", async ({ app }) => {
    await app.reload({ waitUntil: "load" });
    // The explorer mounts only after the privacy gate passes, so its tree (or button) means the gate has settled.
    await explorerReady(app).waitFor({ timeout: 30_000 });

    await expect(app.getByRole("dialog").filter({ hasText: PRIVACY_TITLE })).toHaveCount(0, { timeout: 10_000 });
  });

  test("opening a paper URL after a reload never shows Cannot open this source", async ({ app }) => {
    // Take the first paper from the papers list; a paper row click routes to /papers?paper=<id>.
    await openInProject(app, "/papers");
    // Skip papers other specs made and trashed through the raw bridge.
    const card = app.locator("h3.entity-card-title").filter({ hasNotText: /^e2e-paper-/ }).first();
    await card.waitFor({ timeout: 30_000 }).catch(() => {});
    test.skip((await card.count()) === 0, "the open project has no paper to open");
    // The card's own title button is a hidden overlay, so click the visible heading. Its start: a long title wraps
    // around the floated card controls, so the box centre can sit under the Reading status select.
    await card.click({ position: { x: 4, y: 4 } });
    await app.waitForURL(/[?&]paper=/, { timeout: 20_000 });
    const paperUrl = app.url();

    // Open the paper URL straight, as a fresh start would.
    await app.goto(paperUrl, { waitUntil: "load" });
    // Wait for the reader or its source loader first, so the 0-count check below cannot pass before the loader shows.
    await app.getByText("Resolving source…", { exact: true }).or(app.locator(".reader-screen")).or(app.locator("h1.record-title")).first().waitFor({ state: "visible", timeout: 30_000 });

    // Let source resolution finish before asserting, so the error can have shown.
    await expect(app.getByText("Resolving source…", { exact: true })).toHaveCount(0, { timeout: 30_000 });
    await expect(app.getByText("Opening paper…", { exact: true })).toHaveCount(0, { timeout: 30_000 });
    await expect(app.getByRole("heading", { name: "Cannot open this source", exact: true })).toHaveCount(0);
  });
});
