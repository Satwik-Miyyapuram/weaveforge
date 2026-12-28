import { ManageSettingsUseCase, type Experiment, type IWorkspaceFs, type Share } from "@weaveforge/core";
import type { BackendConfig } from "@/backend/parts";
import { activeProjectFolder } from "@/backend/providers/files/active-project-folder";
import { FileBlobStore } from "@/backend/providers/files/file-blob-store";
import type { FileRepositories } from "@/backend/providers/files/wire-file-backend";
import { wirePostgrestBackend, type WiredPostgrestBackend } from "@/backend/providers/postgrest/wire-postgrest-backend";
import { systemClock } from "@/lib/parts";
import { FileModeBlobStore } from "./file-mode-blob-store";
import { guardOrgDb } from "./org-db-guard";
import { readOnlyDb } from "./read-only-repositories";

/** 0.9.8: a wired backend with its personal repositories from files. The integrations store exists only here; the server wiring has none. */import type { NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import type { NoteBringIn } from "@/features/collab/application/bring-in";
import type { RelayLinks } from "./facades/sharing";
import type { RelaySupervisionFeed } from "@/features/sharing/infrastructure/relay-supervision-feed";

export type PersonalBackend = WiredPostgrestBackend &
  Pick<FileRepositories, "integrationsStore" | "projectPrefs"> & {
    /** Present when the build names a relay: where a check-in publishes the plan and logbook (0.9.12). */
    supervisionFeed?: Pick<RelaySupervisionFeed, "publish">;
    /** Present when the build names a relay: view links for relay-shared items (0.9.12). */
    relayLinks?: RelayLinks;
    /** Present when the build names a relay: where each note keeps its share key. */
    noteShareKeys?: NoteShareKeys;
    /** Present when the build names a relay: the notes others shared with me over it (not org rows). */
    receivedRelayNotes?: () => Promise<Share[] | null | "unreachable">;
    /** Present when the build names a relay: an experiment snapshot shared with me, by its key (0.9.12). */
    readSharedExperiment?: (key: string) => Promise<Experiment | null>;
    /** Present when the build names a relay: merges a shared note's relay copy into its file (0.9.12). */
    noteBringIn?: (noteId: string) => NoteBringIn;
    /** Present when the build names a relay: where each paper keeps its summary's share key (0.9.12). */
    paperShareKeys?: NoteShareKeys;
    /** Present when the build names a relay: merges a shared paper summary's relay copy into its file (0.9.12). */
    paperBringIn?: (paperId: string) => NoteBringIn;
    /** Present when the build names a relay: re-keys the open project's papers shared before the `pap-` prefix. */
    rekeyOldPaperShares?: () => void;
  };

/**
 * Every personal-data key of the file backend. The record is typed over
 * `keyof FileRepositories`, so adding a repository fails to compile until it is
 * listed here, and the test compares these keys with what wireFileBackend builds.
 */
export const PERSONAL_REPOSITORY_KEYS: Record<keyof FileRepositories, true> = {
  paperRepository: true,
  libraryPinRepository: true,
  citationAlertTrackRepository: true,
  annotationPinRepository: true,
  tagRepository: true,
  paperTagRepository: true,
  paperFieldRepository: true,
  paperRelationRepository: true,
  projectRepository: true,
  experimentRepository: true,
  metricRepository: true,
  logEntryRepository: true,
  reportSectionRepository: true,
  readingListRepository: true,
  readingListItemRepository: true,
  rawVaultPageRepository: true,
  milestoneRepository: true,
  readerAnnotationRepository: true,
  settingsRepository: true,
  dashboardLayoutRepository: true,
  graphSettingsRepository: true,
  quotationTypeRepository: true,
  bibliographyCollectionStore: true,
  screeningRepository: true,
  integrationsStore: true,
  projectPrefs: true,
  aiProposalStore: true,
  aiAuditStore: true,
};

/**
 * Wired PostgREST key names whose personal counterpart is a file repository under
 * another name: the overlay points the wired key at the file repository.
 */
export const PERSONAL_ALIASES: Record<string, keyof FileRepositories> = {
  projectBibliographyCollection: "bibliographyCollectionStore",
  annotationQuotationTypeRepository: "quotationTypeRepository",
};

/**
 * Overlays the file repositories on a PostgREST-wired backend: each personal key
 * is replaced by its file counterpart (aliases included), and every other key (org,
 * sharing, db, use cases) is kept as wired. Platform-neutral: desktop and the browser
 * wiring both use it.
 */
export function overlayFileRepositories<W extends object>(
  postgrestBackend: W,
  fileRepos: FileRepositories,
): Omit<W, keyof FileRepositories> & FileRepositories {
  const aliased = Object.fromEntries(
    Object.entries(PERSONAL_ALIASES).map(([alias, target]) => [alias, fileRepos[target]]),
  );
  return { ...postgrestBackend, ...fileRepos, ...aliased } as Omit<W, keyof FileRepositories> & FileRepositories;
}

/**
 * Shared composition for browser, desktop, and no-account file backends:
 * wires PostgREST in filesMode over readOnlyDb, overlays file repositories,
 * rebuilds ManageSettingsUseCase over the file settings repo, wraps
 * FileModeBlobStore, and guards the org db client.
 */
export function composeFileBackend<E extends object = Record<string, never>>(opts: {
  config: BackendConfig;
  projectContext: { projectId: string | null };
  pid: () => string | null;
  fs: IWorkspaceFs;
  buildFiles: (ctx: {
    postgrest: WiredPostgrestBackend;
    projectRoot: () => string;
  }) => FileRepositories;
  extra?: (ctx: {
    postgrest: WiredPostgrestBackend;
    files: FileRepositories;
    projectRoot: () => string;
  }) => E;
}): PersonalBackend & E {
  const postgrest = wirePostgrestBackend(opts.config, opts.projectContext, opts.pid, undefined, { filesMode: true }, readOnlyDb);
  const projectRoot = activeProjectFolder(opts.projectContext);
  const files = opts.buildFiles({ postgrest, projectRoot });
  const manageSettings = new ManageSettingsUseCase({ repository: files.settingsRepository, clock: systemClock });
  return {
    ...overlayFileRepositories(postgrest, files),
    manageSettings,
    rawBlobStore: new FileModeBlobStore(new FileBlobStore(opts.fs, projectRoot), postgrest.rawBlobStore),
    db: guardOrgDb(postgrest.db),
    ...(opts.extra ? opts.extra({ postgrest, files, projectRoot }) : ({} as E)),
  };
}

/**
 * The keys of the wired PostgREST backend that stay on the server: org, sharing,
 * relay, auth and infrastructure. Any other key must be a personal key or alias.
 */
export const SERVER_BACKEND_KEYS: ReadonlySet<string> = new Set([
  "config", // backend connection settings, not user data
  "db", // database client; guarded by readOnlyDb in read-only mode
  "session", // current-user identity provider, not stored data
  "auth", // sign-in service (Supabase), not stored data
  "projectContext", // active project id, not stored data
  "releaseNoticesRepository", // release notices are published by the server, not user data
  "manageSettings", // settings use case; the desktop overlay rebuilds it over the file settings repo
  "shareRepository", // share links live on the org server
  "commentRepository", // shared comment threads live on the org server
  "sharedReader", // reads content shared through the org server
  "memberRepository", // org membership
  "supervisionRepository", // supervisor sharing lives on the org server
  "rawBlobStore", // shared blob storage on the org server
  "labSnapshotRepository", // lab snapshots are shared org data
  "dispose", // lifecycle hook for the wired backend, not data
]);

/** Keys of `wiredKeys` that are neither a personal key, an alias nor a listed server key. */
export function unclassifiedKeys(wiredKeys: readonly string[]): string[] {
  return wiredKeys.filter(
    (key) => !(key in PERSONAL_REPOSITORY_KEYS) && !(key in PERSONAL_ALIASES) && !SERVER_BACKEND_KEYS.has(key),
  );
}
