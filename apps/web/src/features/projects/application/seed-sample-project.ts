import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";

// The sample seed never writes credentials or tokens.
const NO_SECRETS = { load: async () => ({}), save: async () => {} } as never;

export interface SampleProjectFallback {
  createProject(name: string): Promise<{ id: string }>;
  seedStarterItems(projectId: string): Promise<void>;
}

/**
 * Seeds a sample workspace so first-time users can explore papers, notes,
 * experiments, and the graph right away — whether they are in a local folder
 * (full MSc Thesis Showcase) or signed into a cloud/web account without a
 * local workspace folder (starter project via the active backend).
 */
export async function seedSampleProject(
  fallback?: SampleProjectFallback,
): Promise<{ projectId: string }> {
  const fs = activeWorkspaceFs();
  if (fs) {
    const { seedShowcaseFiles } = await import("@/features/showcase");
    const { projectId } = await seedShowcaseFiles({
      fs,
      settings: workspaceSettings,
      secrets: NO_SECRETS,
      readChart: async () => null,
    });
    return { projectId };
  }
  if (!fallback) {
    throw new Error("Could not create the sample project in this mode.");
  }
  const project = await fallback.createProject("Sample Workspace");
  await fallback.seedStarterItems(project.id);
  return { projectId: project.id };
}
