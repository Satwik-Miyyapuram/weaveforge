import type { BackendConfig } from "@/backend/parts";
import { wireFileBackend } from "@/backend/providers/files/wire-file-backend";
import { shareKeysOnOpen } from "@/backend/providers/files/project-local-maps";
import type { SettingsSection } from "@/backend/providers/files/file-tag-repo";
import type { SecretsStore } from "@/features/settings/infrastructure/parts";
import { DeviceSecretsStore } from "@/backend/device-secrets-store";
import { DesktopWorkspaceFs, type VaultFileBridge } from "@/features/workspace/infrastructure/parts";
import { folderLock } from "@/features/workspace/application/folder-lock";
import { liveStripFollowups, showStripNotice } from "./paper-id-strip-followups";
import { composeFileBackend, type PersonalBackend } from "./with-file-repositories";
import { sharedPaperCheck } from "./paper-share-check";
import { relayShares } from "./relay-shares";

/**
 * The desktop's personal-data backend for 0.9.7: the PostgREST backend with its
 * personal repositories replaced by file repositories over the shell's vault.
 * Org, sharing and relay rows stay on PostgREST.
 *
 * The shell is already rooted at the chosen folder, so the file repositories
 * need no folder to be connected yet; they only run when the migration is
 * verified, and the folder reload rewires them when it changes.
 */
export function wireDesktopFileBackend(
  bridge: VaultFileBridge,
  settings: SettingsSection,
  // Credentials live in the OS keychain (one entry per field): they survive a restart and never reach a file or the server.
  secrets: SecretsStore = new DeviceSecretsStore(),
): (config: BackendConfig, projectContext: { projectId: string | null }, pid: () => string | null) => PersonalBackend {
  return (config, projectContext, pid) => {
    const fs = new DesktopWorkspaceFs(bridge);
    let shareKeysReady: ReturnType<typeof shareKeysOnOpen>;
    return composeFileBackend({
      config,
      projectContext,
      pid,
      fs,
      buildFiles: ({ postgrest, projectRoot }) => {
        // The id strip runs only once the share list is read for a signed-in user: a throw leaves the papers stamped and retried on the next open.
        const isShared = sharedPaperCheck(
          (id) => postgrest.shareRepository.listForResource("paper", id),
          () => postgrest.session.getCurrentUserId(),
        );
        shareKeysReady = shareKeysOnOpen(fs, projectRoot);
        return wireFileBackend({
          fs,
          projectRoot,
          settings,
          secrets,
          shareKeysReady,
          paperIdStrip: { isShared, onStripped: liveStripFollowups(projectContext), onNotice: showStripNotice },
          inkRun: (fn) => folderLock.run(fn),
        });
      },
      extra: ({ postgrest, files, projectRoot }) =>
        relayShares(postgrest, fs, files.rawVaultPageRepository, files.paperRepository, files.experimentRepository, projectRoot, shareKeysReady),
    });
  };
}
