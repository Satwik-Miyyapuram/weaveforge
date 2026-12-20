import { LEGACY_INK_DIR, type IWorkspaceFs } from "@weaveforge/core";
import { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import { paperIdStripOnOpen, rekeyMovedFolder, rekeyPaperKey, shareArtifactClash } from "@/features/papers/infrastructure/paper-id-strip";
import { FileAnnotationPinRepository } from "@/features/papers/infrastructure/file-annotation-pin-repository";
import { FileNoteRepository } from "@/features/notes/infrastructure/file-note-repo";
import { FileMilestoneRepository } from "@/features/plan/infrastructure/file-milestone-repo";
import { FileReaderAnnotationRepository } from "@/features/reader/infrastructure/file-annotation-repository";
import { FileScreeningRepository } from "@/features/reading-lists/infrastructure/file-screening-repository";
import { WorkspaceListFilesPort } from "@/features/reading-lists/infrastructure/shell-list-files-port";
import type { SecretsStore } from "@/features/settings/infrastructure/parts";
import { FileAiAuditStore } from "./file-ai-audit-store";
import { FileAiProposalStore } from "./file-ai-proposal-store";
import { FileCitationAlertTrackRepository } from "./file-citation-alert-track-repo";
import { FileExperimentRepository } from "./file-experiment-repo";
import { FileLibraryPinRepository, migrateLibraryPins } from "./file-library-pin-repo";
import { moveNoteShareKeys } from "./note-share-keys";
import { shareKeysOnOpen } from "./project-local-maps";
import { FileLogEntryRepository } from "./file-log-entry-repo";
import { FileMetricRepository } from "./file-metric-repo";
import { FilePaperFieldRepository } from "./file-paper-field-repo";
import { FileProjectRepository } from "./file-project-repo";
import { FileReadingListItemRepository, FileReadingListRepository } from "./file-reading-list-repo";
import { FilePaperRelationRepository } from "./file-relation-repo";
import { FileReportSectionRepository } from "./file-report-section-repo";
import {
  FileBibliographyCollectionStore,
  FileIntegrationsStore,
  FileProjectPrefs,
  FileDashboardLayoutRepository,
  FileGraphSettingsRepository,
  FileQuotationTypeRepository,
  FileSettingsRepository,
} from "./file-settings-repos";
import { FileProjectSettings } from "./project-settings";
import { migratedOnOpen, oncePerOpen } from "./project-settings-migration";
import { FilePaperTagRepository, FileTagRepository, type SettingsSection } from "./file-tag-repo";
import { rootOf, type ProjectRoot } from "./file-entity-store";
import { clearScreensOnWrite } from "./clear-screens-on-write";
import { gateUntilItemIdsStripped, itemStripMarkerPath } from "./item-id-strip";
import type { InkFolderRun } from "@/features/ink/infrastructure/parts";

/** The ink module loads only when a folder opens, so it stays out of every route's first load. */
const inkParts = () => import("@/features/ink/infrastructure/parts");

/**
 * Everything the file backend builds for one folder, keyed as the
 * `WiredPostgrestBackend` keys it replaces. Org and sharing rows (comments,
 * share links, members) are not here: they stay on PostgREST.
 */
export interface FileRepositories {
  readonly paperRepository: FilePaperRepository;
  readonly libraryPinRepository: FileLibraryPinRepository;
  readonly citationAlertTrackRepository: FileCitationAlertTrackRepository;
  readonly annotationPinRepository: FileAnnotationPinRepository;
  readonly tagRepository: FileTagRepository;
  readonly paperTagRepository: FilePaperTagRepository;
  readonly paperFieldRepository: FilePaperFieldRepository;
  readonly paperRelationRepository: FilePaperRelationRepository;
  readonly projectRepository: FileProjectRepository;
  readonly experimentRepository: FileExperimentRepository;
  readonly metricRepository: FileMetricRepository;
  readonly logEntryRepository: FileLogEntryRepository;
  readonly reportSectionRepository: FileReportSectionRepository;
  readonly readingListRepository: FileReadingListRepository;
  readonly readingListItemRepository: FileReadingListItemRepository;
  readonly rawVaultPageRepository: FileNoteRepository;
  readonly milestoneRepository: FileMilestoneRepository;
  readonly readerAnnotationRepository: FileReaderAnnotationRepository;
  readonly settingsRepository: FileSettingsRepository;
  readonly dashboardLayoutRepository: FileDashboardLayoutRepository;
  readonly graphSettingsRepository: FileGraphSettingsRepository;
  readonly quotationTypeRepository: FileQuotationTypeRepository;
  readonly bibliographyCollectionStore: FileBibliographyCollectionStore;
  readonly screeningRepository: FileScreeningRepository;
  readonly integrationsStore: FileIntegrationsStore;
  readonly projectPrefs: FileProjectPrefs;
  readonly aiProposalStore: FileAiProposalStore;
  readonly aiAuditStore: FileAiAuditStore;
}

export interface FileBackendParts {
  fs: IWorkspaceFs;
  /** The workspace settings file (`WorkspaceSettingsFile` satisfies this). */
  settings: SettingsSection;
  secrets: SecretsStore;
  /** The active project's folder, asked per call; "" (the workspace root) when left out. */
  projectRoot?: ProjectRoot;
  /**
   * Set only where the id strip pass may run (desktop with share state known, or no account).
   * Left out, the pass never runs over this folder (web/OPFS, the showcase seed).
   */
  paperIdStrip?: { isShared: (id: string) => Promise<boolean>; onStripped?: (moved: Record<string, string>) => void | Promise<void>; onNotice?: (counts: { skipped: number; failed: number }) => void };
  /** The folder lock the open pass copies legacy ink under; unlocked when left out. */
  inkRun?: InkFolderRun;
  /** The open project's share-key move (`shareKeysOnOpen`), shared with the relay's key maps; built here when left out. */
  shareKeysReady?: () => Promise<void>;
}

/**
 * Builds every personal-data repository over one folder. Nothing here opens a
 * database or a network connection: the folder is the only store. `parts.fs`
 * must already be rooted at the chosen folder (the desktop bridge does that, and
 * tests pass memory), and repositories take paths relative to it, inside the
 * active project's folder (`parts.projectRoot`).
 */
export function wireFileBackend(parts: FileBackendParts): FileRepositories {
  const { settings, secrets } = parts;
  const fs = clearScreensOnWrite(parts.fs);
  const root: ProjectRoot = parts.projectRoot ?? (() => "");
  // Per-project settings live in each project's own folder, so a rename or delete carries them along.
  // The 0.9.14 workspace keys move in before a project's first read, and its share keys with them.
  const shareKeys = parts.shareKeysReady ?? shareKeysOnOpen(fs, root);
  const projectSettings = migratedOnOpen(new FileProjectSettings(fs), settings, root, shareKeys);
  const integrations = new FileIntegrationsStore(projectSettings, secrets);
  const paperOpen = parts.paperIdStrip
    ? oncePerFolder(root, paperIdStripOnOpen(fs, root, projectSettings, parts.paperIdStrip.isShared, parts.paperIdStrip.onStripped, parts.paperIdStrip.onNotice))
    : undefined;
  const stripHook = paperOpen ? { onOpen: paperOpen } : {};
  // The legacy ink copy runs on open, not on a lookup miss: the id strip keeps an id until its ink is copied.
  const inkOpen = oncePerFolder(root, async () => new (await inkParts()).FolderInkNotes(() => fs, { run: parts.inkRun }).copyLegacyInk());
  // Item files drop their ids after the paper pass, so old paper ids in their links are known.
  const items = paperOpen
    ? gateUntilItemIdsStripped(fs, root, {
        inkUncopied: async (id) => (await (await inkParts()).legacyInkPages(fs, id)).length > 0,
        before: async () => {
          await paperOpen();
          // A done strip no longer waits on ink: old `.ink/` folders are settled in the background,
          // once per session, and a lookup miss still copies what is owed.
          if (!(await fs.stat(itemStripMarkerPath(root)))) await inkOpen();
          else if (await fs.stat(LEGACY_INK_DIR)) void inkOpen().catch(() => {});
        },
      })
    : fs;
  // A share moves the paper's key from its path (also its file path) to its new id.
  const rekeyKey = (from: string, to: string) => rekeyPaperKey(fs, projectSettings, rootOf(root), from, to, from);
  const checkShare = (from: string, to: string) => shareArtifactClash(fs, rootOf(root), from, to);
  const papers = new FilePaperRepository(fs, root, { ...stripHook, rekeyKey, checkShare });
  const paperFields = new FilePaperFieldRepository(papers, projectSettings, fs, root);
  return {
    paperRepository: papers,
    libraryPinRepository: new FileLibraryPinRepository(papers, fs, root, oncePerOpen(root, (open) => migrateLibraryPins(fs, open, items), "Moving library pins into the project folder did not finish.")),
    citationAlertTrackRepository: new FileCitationAlertTrackRepository(projectSettings, root),
    annotationPinRepository: new FileAnnotationPinRepository(fs, root),
    tagRepository: new FileTagRepository(papers, settings),
    paperTagRepository: new FilePaperTagRepository(papers),
    paperFieldRepository: paperFields,
    paperRelationRepository: new FilePaperRelationRepository(papers, fs, root),
    projectRepository: new FileProjectRepository(fs, async (from, to) => {
      try {
        // Shared notes keep their share keys at their new paths (0.9.12).
        await moveNoteShareKeys(fs, from, to);
        await rekeyMovedFolder(fs, projectSettings, from, to);
      } finally {
        // Sync passwords sit in the keychain, outside the folder: they follow it by name.
        await integrations.moveProject(from, to);
      }
    }, (id) => integrations.moveProject(id, null)),
    experimentRepository: new FileExperimentRepository(items, root),
    metricRepository: new FileMetricRepository(items, root),
    logEntryRepository: new FileLogEntryRepository(items, root),
    reportSectionRepository: new FileReportSectionRepository(items, root),
    readingListRepository: new FileReadingListRepository(items, root),
    readingListItemRepository: new FileReadingListItemRepository(items, root),
    rawVaultPageRepository: new FileNoteRepository(items, root),
    milestoneRepository: new FileMilestoneRepository(items, root),
    readerAnnotationRepository: new FileReaderAnnotationRepository(
      fs,
      root,
      (id) => papers.pathOf(id),
      () => papers.files(),
    ),
    settingsRepository: new FileSettingsRepository(settings, secrets),
    dashboardLayoutRepository: new FileDashboardLayoutRepository(projectSettings),
    graphSettingsRepository: new FileGraphSettingsRepository(projectSettings),
    quotationTypeRepository: new FileQuotationTypeRepository(projectSettings, root),
    bibliographyCollectionStore: new FileBibliographyCollectionStore(projectSettings),
    screeningRepository: new FileScreeningRepository(new WorkspaceListFilesPort(fs, root)),
    integrationsStore: integrations,
    projectPrefs: new FileProjectPrefs(projectSettings),
    aiProposalStore: new FileAiProposalStore(fs),
    aiAuditStore: new FileAiAuditStore(fs),
  };
}

/** `run` once per project folder: the paper repository and the item gate share one paper pass. */
function oncePerFolder(root: ProjectRoot, run: () => Promise<void>): () => Promise<void> {
  const runs = new Map<string, Promise<void>>();
  return () => {
    const folder = rootOf(root);
    let pending = runs.get(folder);
    if (!pending) {
      pending = run();
      runs.set(folder, pending);
    }
    return pending;
  };
}
