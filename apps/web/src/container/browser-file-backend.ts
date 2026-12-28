import type { IWorkspaceFs } from "@weaveforge/core";
import type { BackendConfig } from "@/backend/parts";
import { RefusingSecretsStore } from "@/backend/providers/files/refusing-secrets-store";
import { openFileSettingsSection } from "@/backend/providers/files/file-settings-section";
import { wireFileBackend } from "@/backend/providers/files/wire-file-backend";
import { shareKeysOnOpen } from "@/backend/providers/files/project-local-maps";
import { BrowserWorkspaceFs } from "@/features/workspace/infrastructure/parts";
import { announcingFs } from "@/features/workspace/application/web-sync";
import type { WiredBackend } from "./parts";
import { composeFileBackend } from "./with-file-repositories";
import { relayShares } from "./relay-shares";

/** A backend wired in files mode: its personal repositories are file repositories, marked so callers can tell. */
export type BrowserFileBackend = WiredBackend & { readonly filesMode: true };

export type BrowserFileWiring = ((
  config: BackendConfig,
  projectContext: { projectId: string | null },
  pid: () => string | null,
) => BrowserFileBackend) & {
  /** Releases what the wiring opened. The OPFS handle needs no release, so this is a no-op today. */
  close(): Promise<void>;
};

/**
 * The browser and Android personal-data backend: PostgREST with every personal repository
 * replaced by a file repository over `fs`. Org, sharing and relay rows stay on PostgREST.
 * Async because the settings file is read once before the synchronous `wireBackend` runs.
 */
export async function wireBrowserFiles(fs: IWorkspaceFs): Promise<BrowserFileWiring> {
  const settings = await openFileSettingsSection(fs, "");
  const build: (
    config: BackendConfig,
    projectContext: { projectId: string | null },
    pid: () => string | null,
  ) => BrowserFileBackend = (config, projectContext, pid) => {
    let shareKeysReady: ReturnType<typeof shareKeysOnOpen>;
    return composeFileBackend({
      config,
      projectContext,
      pid,
      fs,
      buildFiles: ({ projectRoot }) => {
        shareKeysReady = shareKeysOnOpen(fs, projectRoot);
        return wireFileBackend({ fs, projectRoot, settings, secrets: new RefusingSecretsStore(), shareKeysReady });
      },
      extra: ({ postgrest, files, projectRoot }) => ({
        filesMode: true as const,
        // Notes share over the relay as on desktop, so a web or Android user can share and open shared notes.
        ...relayShares(postgrest, fs, files.rawVaultPageRepository, files.paperRepository, files.experimentRepository, projectRoot, shareKeysReady),
      }),
    });
  };
  return Object.assign(build, { close: async () => {} });
}

export const BROWSER_STORAGE_MESSAGE =
  "This browser's storage could not be opened, so your notes cannot load. Allow site storage (not a private window) and reload.";

/**
 * The OPFS folder for the browser and Android WebView: their personal-data backend.
 * A failure is rethrown with a clear message; nothing falls back to the server.
 */
export async function openBrowserFileWiring(
  // Saves are announced so auto-sync pushes them to the GitHub repo.
  open: () => Promise<IWorkspaceFs> = async () => announcingFs(await BrowserWorkspaceFs.openOpfs()),
): Promise<BrowserFileWiring> {
  try {
    return await wireBrowserFiles(await open());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${BROWSER_STORAGE_MESSAGE} (${detail})`, { cause: error });
  }
}
