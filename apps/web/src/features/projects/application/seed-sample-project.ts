import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";

// The sample seed never writes credentials or tokens.
const NO_SECRETS = { load: async () => ({}), save: async () => {} } as never;

/** True when a local workspace folder is open and can hold a seeded sample project. */
export function canSeedSampleProject(): boolean {
  return activeWorkspaceFs() !== null;
}

/**
 * Writes the built-in MSc Thesis Showcase into the active workspace folder so
 * first-time users can explore papers, notes, experiments, and the graph right away.
 */
export async function seedSampleProject(): Promise<{ projectId: string }> {
  const fs = activeWorkspaceFs();
  if (!fs) {
    throw new Error("Open a workspace folder first to load the sample project.");
  }
  const { seedShowcaseFiles } = await import("@/features/showcase");
  const { projectId } = await seedShowcaseFiles({
    fs,
    settings: workspaceSettings,
    secrets: NO_SECRETS,
    readChart: async () => null,
  });
  return { projectId };
}
