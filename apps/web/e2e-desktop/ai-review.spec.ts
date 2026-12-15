/** AI suggestions in the running Dev app: a draft the local MCP leaves in the folder is reviewed, and only approval writes. */
import type { Page } from "@playwright/test";
import { expect, openInProject, test } from "./dev-app";

// Selectors and formats, all found in apps/web/src and crates/wf-core:
// - Drafts dir ".weaveforge/proposals" (packages/core ai-assistant FOLDER_DRAFTS_DIR); a draft is the JSON the
//   MCP's suggest_create_vault_note writes (crates/wf-core/src/ai/mcp_dispatch.rs): kind, tool, resourceId, content, payload.
// - features/ai-assistant/ui/ai-proposal-review-screen.tsx: rows (.ai-review-row) with "Dismiss" / "Accept", errors as p.form-error[role=alert],
//   a new note as "Created “<title>”" (role=status).

const DRAFTS = ".weaveforge/proposals";

/** Returns the vault path of the first markdown file whose content holds the marker. */
function findNoteWith(page: Page, marker: string): Promise<string | null> {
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
          else if (last.endsWith(".md") && (((await wf.readVaultFile(e.path)) as string | null) ?? "").includes(marker)) return e.path;
        }
      }
      level = next;
    }
    return null;
  }, marker);
}

/** Leaves one create-note draft in the folder, as the local MCP would. */
async function dropDraft(page: Page, title: string): Promise<void> {
  const draft = {
    kind: "create_vault_note",
    tool: "suggest_create_vault_note",
    resourceId: "e2e",
    content: `Create vault note: ${title}`,
    payload: { title, body: `Body of ${title}` },
  };
  await page.evaluate(([path, text]) => (window as any).weaveforge.writeVaultFile(path, text), [`${DRAFTS}/${title}.json`, JSON.stringify(draft)]);
}

test.describe("ai review", () => {
  for (const action of ["Reject", "Approve"] as const) {
    test(`${action}: a folder draft is queued, and only Approve writes a note`, async ({ app }) => {
      const title = `e2e-ai-${action.toLowerCase()}-${Date.now()}`;
      await openInProject(app, "/ai-review");
      await dropDraft(app, title);
      try {
        // The draft is imported on folder change; a reload imports it too.
        const card = app.locator(".ai-review-row").filter({ hasText: title });
        // The queue may already hold other suggestions, so any card counts as loaded.
        await expect(card.or(app.getByText("Nothing to review")).or(app.locator(".ai-review-row").first())).toBeVisible({ timeout: 15_000 });
        if (!(await card.isVisible())) await app.reload();
        await expect(card, "draft is queued for review").toBeVisible({ timeout: 30_000 });
        await expect
          .poll(() => app.evaluate((p) => (window as any).weaveforge.readVaultFile(p), `${DRAFTS}/${title}.json`).catch(() => null), { message: "draft file claimed" })
          .toBeNull();
        expect(await findNoteWith(app, `Body of ${title}`), "nothing written before review").toBeNull();

        await card.getByRole("button", { name: action === "Approve" ? "Accept" : "Dismiss", exact: true }).click();
        await expect(card, "card leaves the queue").toHaveCount(0, { timeout: 15_000 });
        await expect(app.locator("p.form-error[role=alert]"), "review error").toHaveCount(0);
        if (action === "Approve") {
          await expect(app.getByRole("status").filter({ hasText: `Created “${title}”` })).toBeVisible();
          await expect.poll(() => findNoteWith(app, `Body of ${title}`), { timeout: 15_000, message: "note on disk" }).not.toBeNull();
        } else {
          await app.waitForTimeout(2_000);
          expect(await findNoteWith(app, `Body of ${title}`), "rejected draft wrote nothing").toBeNull();
        }
        await app.reload();
        await app.waitForTimeout(3_000);
        await expect(card, "decision survives reload").toHaveCount(0);
      } finally {
        // Leave the Dev workspace as it was: no pending suggestion, draft or note.
        const left = app.locator(".ai-review-row").filter({ hasText: title });
        if (await left.isVisible()) await left.getByRole("button", { name: "Dismiss", exact: true }).click();
        for (const path of [`${DRAFTS}/${title}.json`, `${DRAFTS}/${title}.json.claimed`]) {
          await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), path).catch(() => undefined);
        }
        const note = await findNoteWith(app, `Body of ${title}`);
        if (note) await app.evaluate((p) => (window as any).weaveforge.trashVaultFile(p), note);
      }
    });
  }
});
