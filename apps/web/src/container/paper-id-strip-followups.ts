import { logToApp } from "@/lib/error-report/app-log";
import { showToast } from "@/lib/toast/index";

/**
 * What else holds paper ids once the 0.9.8 id strip pass has moved some to paths.
 *
 * - The PDF text search index is keyed by paper id: its entries for the old ids go, so the
 *   next library index builds them again under the paths.
 * - The IndexedDB copy of a paper web page (`paper-html-store.ts`) is not rekeyed: the pass
 *   runs only over a workspace folder, where the page lives in the folder and was moved with
 *   the paper. An IndexedDB entry under an old id is a cache miss and the page is fetched again.
 */
export interface StripFollowupDeps {
  projectId: () => string | null;
  removePdfTexts: (projectId: string | null, paperIds: readonly string[]) => Promise<void>;
}

export function stripFollowups(deps: StripFollowupDeps): (moved: Record<string, string>) => Promise<void> {
  return async (moved) => {
    try {
      await deps.removePdfTexts(deps.projectId(), Object.keys(moved));
    } catch (error) {
      logToApp({
        level: "warn",
        source: "papers",
        message: "Search index entries for renamed papers were not cleared.",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  };
}

/** The follow-ups over the live search index, for the project the container is on. */
export function liveStripFollowups(projectContext: { projectId: string | null }): (moved: Record<string, string>) => Promise<void> {
  // Captured now, when this backend is wired for its folder: a later project switch must not redirect the clear.
  const projectId = projectContext.projectId;
  return stripFollowups({
    projectId: () => projectId,
    removePdfTexts: async (projectId, ids) => {
      const { removePdfTextsDurably } = await import("@/features/search/application/parts-1");
      await removePdfTextsDurably(projectId, ids);
    },
  });
}

/** The one toast after a pass that left papers on their old id; the app log names each file. */
export function stripNoticeMessage({ skipped, failed }: { skipped: number; failed: number }): string {
  const n = skipped + failed;
  return `${n} ${n === 1 ? "paper" : "papers"} could not be updated to the new paper ids. See the app log for which.`;
}

export function showStripNotice(counts: { skipped: number; failed: number }): void {
  showToast(stripNoticeMessage(counts));
}
