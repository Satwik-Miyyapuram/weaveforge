import { ManageSettingsUseCase, type IShareRepository, type Share } from "@weaveforge/core";
import { activeProjectFolder } from "@/backend/providers/files/active-project-folder";
import type { BackendConfig } from "@/backend/parts";
import { wireFileBackend } from "@/backend/providers/files/wire-file-backend";
import type { SettingsSection } from "@/backend/providers/files/file-tag-repo";
import type { SecretsStore } from "@/features/settings/infrastructure/parts";
import { DeviceSecretsStore } from "@/backend/device-secrets-store";
import { wirePostgrestBackend } from "@/backend/providers/postgrest/wire-postgrest-backend";
import { DesktopWorkspaceFs, type VaultFileBridge } from "@/features/workspace/infrastructure/parts";
import { collabRelayOrigin, systemClock } from "@/lib/parts";
import { folderLock } from "@/features/workspace/application/folder-lock";
import { liveStripFollowups, showStripNotice } from "./paper-id-strip-followups";
import { overlayFileRepositories, type PersonalBackend } from "./with-file-repositories";
import { readOnlyDb } from "./read-only-repositories";
import { guardOrgDb } from "./org-db-guard";
import { FileBlobStore } from "@/backend/providers/files/file-blob-store";
import { FileModeBlobStore } from "./file-mode-blob-store";
import { FileNoteShareKeys } from "@/backend/providers/files/note-share-keys";
import { RelayShareClient } from "@/features/sharing/infrastructure/relay-share-client";
import { RelayShareRepository, type NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { PaperShareKeyRepository, type PaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";
import { seedUpdate } from "@/features/collab/domain/seed-document";
import { sharedPaperCheck } from "./paper-share-check";
import type { FileNoteRepository } from "@/features/notes/infrastructure/file-note-repo";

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
    // The client is guarded before the repositories are built on it, so no repository holds the raw one.
    const postgrest = wirePostgrestBackend(config, projectContext, pid, undefined, { filesMode: true }, readOnlyDb);
    const fs = new DesktopWorkspaceFs(bridge);
    const projectRoot = activeProjectFolder(projectContext);
    // The id strip runs only once the share list is read for a signed-in user: a throw leaves the papers stamped and retried on the next open.
    const isShared = sharedPaperCheck(
      (id) => postgrest.shareRepository.listForResource("paper", id),
      () => postgrest.session.getCurrentUserId(),
    );
    const files = wireFileBackend({ fs, projectRoot, settings, secrets, paperIdStrip: { isShared, onStripped: liveStripFollowups(projectContext), onNotice: showStripNotice }, inkRun: (fn) => folderLock.run(fn) });
    const shares = relayShares(postgrest, fs, files.rawVaultPageRepository, files.paperRepository);
    // Settings writes must reach the folder: the use case is rebuilt over the file repository.
    // The container's database client (db) stays live for org and sharing tables only. 0.9.8:
    // guardOrgDb refuses every table and rpc outside the org allowlist, read or write, before any
    // request; readOnlyDb (above) still refuses writes outside the org write tables. In files mode
    // wirePostgrestBackend builds its own repositories over the same guarded client.
    return {
      ...overlayFileRepositories(postgrest, files),
      manageSettings: new ManageSettingsUseCase({ repository: files.settingsRepository, clock: systemClock }),
      // Personal blobs go to the folder; only the share path's uploadShared reaches the server store.
      rawBlobStore: new FileModeBlobStore(new FileBlobStore(fs, projectRoot), postgrest.rawBlobStore),
      db: guardOrgDb(postgrest.db),
      ...shares,
    };
  };
}

/** 0.9.8: notes share over the relay when the build names one; other shares stay on the org server. */
function relayShares(
  postgrest: ReturnType<typeof wirePostgrestBackend>,
  fs: DesktopWorkspaceFs,
  notes: FileNoteRepository,
  papers: PaperShareKeys,
): { shareRepository: IShareRepository; noteShareKeys?: NoteShareKeys; receivedRelayNotes?: () => Promise<Share[] | null> } {
  // Paper grants reach the org server through the fallback, so the paper key mapping wraps that alone.
  const orgShares = new PaperShareKeyRepository(postgrest.shareRepository, papers);
  const relayOrigin = collabRelayOrigin();
  if (!relayOrigin) return { shareRepository: orgShares };
  const keys = new FileNoteShareKeys(fs, notes);
  const relay = new RelayShareRepository({
    client: new RelayShareClient({ relayOrigin, token: () => postgrest.auth.getAccessToken() }),
    keys,
    seed: async (id) => seedUpdate((await notes.getById(id))?.body ?? ""),
    fallback: orgShares,
  });
  return {
    shareRepository: relay,
    noteShareKeys: keys,
    receivedRelayNotes: () => relay.listReceivedRelayNotes(),
  };
}
