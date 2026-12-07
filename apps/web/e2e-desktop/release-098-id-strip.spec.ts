/**
 * 0.9.8 id strip (phase 2b) in the running Dev app: a project folder holding a 0.9.7 paper (stamped with
 * `weaveforge-id`), its pin and its HTML cache is opened; the paper loses its id line, the pin and the cache
 * follow it to its path, the marker is written, and the paper still opens.
 */
import type { Page } from "@playwright/test";
import { currentProject, deleteProject, expect, openInProject, openProject, openRoute, test } from "./dev-app";

// Selector and file sources (apps/web/src):
// - The pass, its marker and the HTML move: features/papers/infrastructure/paper-id-strip.ts:66, :27, :350.
// - It runs before the papers repository's first read: backend/providers/files/wire-file-backend.ts:96.
// - Pin rows: `.weaveforge/annotation-pins.json` (features/papers/test/paper-id-strip.test.ts:17, :94).
// - Paper row title: components/entity-card.tsx:101 (`h3.entity-card-title`).

const PROJECT = `e2e-strip-${Date.now()}`;
const ID = "0f9e2c1a-7a55-4c5e-9a10-0d98e7f1a001";
const PAPER = `${PROJECT}/papers/strip-alpha.paper.md`;
const PINS = `${PROJECT}/.weaveforge/annotation-pins.json`;
const OLD_HTML = `${PROJECT}/papers/html/${ID}.html`;
const NEW_HTML = `${PROJECT}/papers/strip-alpha.html`;
const MARKER = `${PROJECT}/.weaveforge/paper-id-strip.json`;
const HTML = "<html><body><p>strip cache</p></body></html>";

const read = (app: Page, path: string) => app.evaluate((p) => (window as any).weaveforge.readVaultFile(p) as Promise<string | null>, path);
const write = (app: Page, path: string, text: string) =>
  app.evaluate(([p, t]) => (window as any).weaveforge.writeVaultFile(p, t) as Promise<void>, [path, text] as const);

test.describe.serial("0.9.8 paper id strip", () => {
  let previous: string | null = null;

  test.afterAll(async ({ dev }) => {
    const app = dev.contexts()[0]!.pages()[0]!;
    // The test project goes the way a user deletes one, then the run gets back the project it found open.
    await deleteProject(app, PROJECT);
    if (previous) await openProject(app, previous);
    else await openInProject(app, "/dashboard");
  });

  test("a stamped paper opens id-less with its pin and HTML cache at its path", async ({ app }) => {
    await write(app, PAPER, `---\nweaveforge-id: ${ID}\nweaveforge-type: paper\nwf: 99\ntitle: Strip Alpha\n---\nbody\n`);
    await write(
      app,
      PINS,
      JSON.stringify([{ id: "pin-1", paperId: ID, annotationKey: "k1", reportSectionId: "s1", createdAt: "2026-01-01T00:00:00.000Z" }]),
    );
    await write(app, OLD_HTML, HTML);

    // A project is open first, so the run hands one back after the test folder goes.
    await openInProject(app, "/dashboard");
    previous = await currentProject(app);
    await openProject(app, PROJECT);
    await openRoute(app, "/papers");

    await expect.poll(() => read(app, MARKER), { timeout: 20_000 }).not.toBeNull();
    const paper = (await read(app, PAPER)) ?? "";
    expect(paper).not.toContain("weaveforge-id");
    expect(paper).toContain("title: Strip Alpha");
    const pins = JSON.parse((await read(app, PINS)) ?? "[]") as { paperId: string; annotationKey: string }[];
    expect(pins.map((row) => [row.paperId, row.annotationKey])).toEqual([[PAPER, "k1"]]);
    expect(await read(app, NEW_HTML)).toBe(HTML);
    expect(await read(app, OLD_HTML)).toBeNull();

    // The layout is a saved pref; this test reads cards.
    await app.getByRole("tablist", { name: "Papers layout" }).getByRole("tab", { name: "Cards" }).click();
    await expect(app.locator("h3.entity-card-title", { hasText: "Strip Alpha" })).toBeVisible({ timeout: 15_000 });
  });

  test("a second open changes nothing", async ({ app }) => {
    const before = await read(app, PAPER);
    const marker = await read(app, MARKER);
    await app.reload();
    await openRoute(app, "/papers");
    await expect(app.locator("h3.entity-card-title", { hasText: "Strip Alpha" })).toBeVisible({ timeout: 15_000 });
    expect(await read(app, PAPER)).toBe(before);
    expect(await read(app, MARKER)).toBe(marker);
  });
});
