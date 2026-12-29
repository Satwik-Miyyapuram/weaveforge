/**
 * Full composition root (lazy-loaded via ensureContainer).
 *
 * Knows about concrete implementations and wires them to AppContainer facades.
 * Heavy optional graphs (integrations, AI executors, collab) load via dynamic import.
 */

import { NoteImageAssetStore } from "@/features/vault/infrastructure/note-image-store";
import type { IVaultAssetStore } from "@/features/vault/domain/vault-assets";
import {
  ImportPaperUseCase,
  AddRelationUseCase,
  CheckCitationAlertsUseCase,
  LinkCitationsUseCase,
  ManageReadingListUseCase,
  ScreenItemsUseCase,
  ManageSharingUseCase,
  ManageCommentsUseCase,
  CreateShareLinkUseCase,
  RedeemShareLinkUseCase,
  ManageShareLinksUseCase,
  RevokeShareLinkUseCase,
  PinSharedResourceUseCase,
  DuplicateSharedPaperUseCase,
  ManagePaperFieldsUseCase,
  UpdatePaperUseCase,
  RemoveRelationUseCase,
  AppendPaperNoteUseCase,
  PushPaperToZoteroUseCase,
  AiProposalExecutorRegistry,
} from "@weaveforge/core";
import type { AiToolName, PaperMetadata } from "@weaveforge/core";
import {
  createContainerLifecycle,
  createLibraryTidy,
  HttpAccountProvisioner,
  IdbReferenceLookupCache,
  PrefetchingAddPaperUseCase,
  reportCitationAlertError,
  VaultAssetStore,
  WebCryptoShareLinkTokenHasher,
  wireBackend,
  type WiredBackend,
} from "@/container/parts";
import { createReferenceActions, ReferenceLookupService } from "@/features/reader/application/parts-2";
import { searchLiterature } from "@/features/papers/application/discover-papers";
import { localZoteroCollection } from "@/features/papers/infrastructure/parts";
import { asPaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";
import { keyedCreateShareLink, keyedManageShareLinks } from "./container/facades/share-link-paper-keys";
import { DeletePaperUseCase, ImportLocalZoteroUseCase, LoadPapersScreenUseCase } from "@/features/papers/application/parts-1";
// Adding a paper also asks for its PDF, so a paper imported after the folder
// was adopted reaches `papers/pdf/` without a restart (explorer plan §8).
import { LoadExperimentsScreenUseCase } from "@/features/experiments/application/parts";
import { LoadVaultScreenUseCase } from "@/features/vault/application/parts";
import { withDeleteTrashesFile } from "@/features/vault/application/delete-trashes-file";
import { withRenameLinkRewrite } from "@/features/vault/application/rename-updates-links";
import { LoadReportScreenUseCase } from "@/features/report/application/parts";
import { LoadPlanScreenUseCase } from "@/features/plan/application/parts";
import { LoadReadingListsScreenUseCase } from "@/features/reading-lists/application/parts";
import { DuplicateSharedVaultPageUseCase } from "@/features/library/application/duplicate-shared-vault.use-case";
import { LoadSharedWithMeScreenUseCase } from "@/features/sharing/application/parts";
import { rustShareLinkRepository } from "@/backend/providers/postgrest/rust-repository";
import {
  FILES_MODE_CRDT_TYPES,
  limitCrdtSnapshotStore,
  limitCrdtUpdateStore,
} from "@/features/collab/infrastructure/files-mode-crdt-limit";
import { readBackendConfig } from "@/backend/parts";
import {
  PapersFacade,
  PaperFieldsFacade,
  ZoteroFacade,
  GraphFacade,
  PlanFacade,
  LogbookFacade,
  ReportFacade,
  VaultFacade,
  ExperimentsFacade,
  DashboardFacade,
  SettingsFacade,
  AiAssistantFacade,
  AiProposalFacade,
  OrgFacade,
  SharingFacade,
  ProjectsFacade,
  AuthFacade,
  SyncFacade,
  ReadingListsFacade,
  ReaderReferencesFacade,
  WorkspaceFacade,
  CollabFacade,
  InkFacade,
  type AppContainer,
} from "@/container/facades";
import { FolderInkNotes } from "@/features/ink/infrastructure/parts";
import { folderLock } from "@/features/workspace/application/folder-lock";
import { trashDeletedNote } from "@/features/workspace/application/trash-note-files";
import {
  activeWorkspaceFs,
  closeFolder,
} from "@/features/workspace/application/workspace-folder";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { watchInputIdle } from "@/container/input-idle-release";
import { logToApp } from "@/lib/error-report/app-log";
import { showToast } from "@/lib/toast/index";
import { loadCore } from "@/lib/rust-core";
import type { ProjectContext } from "@/lib/parts-2";
import { timeId } from "@/lib/time-id";
import { collabRelayOrigin, randomBytes, readInkHapticsOn, systemClock, uuidIds } from "@/lib/parts";
import type { ProjectLwwInvalidator } from "@/lib/cache/parts-1";
import { FetchingBlobStore } from "@/storage/fetching-blob-store";
import { PaperImageStore } from "@/features/papers/infrastructure/parts-1";
import { ReportImageStore } from "@/features/report/infrastructure/parts";
import { LogImageStore } from "@/features/logbook/infrastructure/parts";
import { ExperimentArtifactStore } from "@/features/experiments/infrastructure/parts";
import { createCredentialReader } from "@/integrations/parts";
import { WorkspaceSearch } from "@/features/search/application/workspace-search";
import { clearActiveProvider } from "@/features/ai-assistant/application/parts";
import { openBrowserFileWiring } from "@/container/browser-file-backend";
import { wireDesktopFileBackend } from "@/container/desktop-file-backend";
import { isLocalMode } from "@/backend/providers/files/no-account-mode";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { watchProjectChannel } from "@/container/project-watch";
import { backupInkNote, wireInkChunkStore } from "@/container/wire-ink-chunks";
import { createMetadataResolvers } from "@/container/metadata-resolvers";
import { localUserSession } from "@/container/local-user-session";

export interface CreatedAppContainer {
  container: AppContainer;
  projectLww: ProjectLwwInvalidator;
  /**
   * Release everything this container registered.
   *
   * `bootstrap.ts` builds a container per configuration, and the previous one is
   * replaced the moment the backend or storage provider changes. Without this,
   * each generation left behind: two dozen repository-cache registrations, its
   * session-reset hook (so a later sign-out ran every generation's), and a
   * joined private realtime channel.
   */
  dispose: () => void;
}

/** Shared notes go live over the relay when the build names one and the backend keeps share keys. */
function collabRelay(backend: WiredBackend) {
  const origin = collabRelayOrigin();
  const keys = backend.noteShareKeys;
  if (!origin || !keys) return undefined;
  const paperKeys = backend.paperShareKeys;
  const papers = paperKeys ? { keys: paperKeys, bringIn: backend.paperBringIn } : undefined;
  return { origin, token: () => backend.auth.getAccessToken(), keys, bringIn: backend.noteBringIn, papers };
}

export async function createAppContainer(): Promise<CreatedAppContainer> {
  const [
    { wireIntegrations },
    { wireCitationSources },
    { GENERATED_MCP_ENABLED, GENERATED_MCP_PROPOSAL_EXECUTOR_FACTORY, GENERATED_MCP_TOOL_NAMES },
    { rustCrdtUpdateStore, rustCrdtSnapshotStore },
  ] = await Promise.all([
    import("@/integrations/wire-integrations"),
    import("@/integrations/parts"),
    import("@/deployment/generated-registry"),
    import("@/features/collab/infrastructure/parts"),
  ]);

  const projectContext: ProjectContext = { projectId: null };
  const pid = () => projectContext.projectId;
  const lifecycle = createContainerLifecycle(projectContext, pid);
  const projectLww = lifecycle.projectLww;
  // Assigned below, once the container exists. Every repository write routes
  // through this hook, and the search index has to hear about them or an edit
  // stays invisible to search until the next reload.
  let search: WorkspaceSearch | null = null;
  // Before `wireBackend`: wiring is what registers the repository caches, and
  // registering them is what collects the disposers.
  lifecycle.installHooks((resourceType) => {
    projectLww.notifyPeers(resourceType);
    search?.markStale(resourceType);
  });
  // 0.9.8: personal data is the folder's files on every platform. The desktop shell wires its
  // folder over the vault bridge; the browser and Android WebView open their OPFS folder. An
  // old user with data still on the server is stopped earlier by the Install 0.9.7 gate.
  // No account wires its own folder inside `wireBackend`, so OPFS is not opened for it.
  const shell = desktop();
  // Desktop only: idle input lowers WebView2's memory level and lets read caches go.
  if (shell) watchInputIdle(shell);
  const personal = shell
    ? wireDesktopFileBackend(shell, workspaceSettings)
    : isLocalMode()
      ? undefined
      : await openBrowserFileWiring();
  const backend = wireBackend(readBackendConfig(), projectContext, pid, personal);
  watchProjectChannel(projectLww, backend, pid());

  // Files mode: the server CRDT log keeps only the non-personal types (files-mode-crdt-limit).
  const filesMode = backend.filesMode;
  const crdtUpdateStore = filesMode
    ? limitCrdtUpdateStore(rustCrdtUpdateStore(backend.db), FILES_MODE_CRDT_TYPES)
    : rustCrdtUpdateStore(backend.db);
  const crdtSnapshotStore = filesMode
    ? limitCrdtSnapshotStore(rustCrdtSnapshotStore(backend.db), FILES_MODE_CRDT_TYPES)
    : rustCrdtSnapshotStore(backend.db);

  const vaultPageRepository = backend.rawVaultPageRepository;
  const paperRepository = backend.paperRepository;
  const logEntryRepository = backend.logEntryRepository;
  const reportSectionRepository = backend.reportSectionRepository;
  const experimentRepository = backend.experimentRepository;
  const milestoneRepository = backend.milestoneRepository;
  const readingListRepository = backend.readingListRepository;
  const readingListItemRepository = backend.readingListItemRepository;
  const commentRepository = backend.commentRepository;
  const encryptedBlobStore = new FetchingBlobStore(backend.rawBlobStore);

  // Personal AI data: folder files in files mode, PostgREST otherwise (wired in wirePostgrestBackend).
  const aiProposalStore = backend.aiProposalStore;
  const aiAuditStore = backend.aiAuditStore;
  // Folder records (AI proposals and their audit lines) are named by time, not a uuid; the server keeps uuids.
  const recordId = filesMode ? () => timeId() : () => uuidIds.newId();

  // Pictures go to the folder, which needs no account: signed out, they file under the local user.
  const assetSession = localUserSession(backend.session);
  // In a folder, an item's new pictures sit in its ink folder as image-<n>; old refs and pathless repos keep the bucket.
  const besideItsFile = <S extends IVaultAssetStore>(repo: object, bucket: S): S | NoteImageAssetStore => {
    const pathOf = (repo as { pathOf?: (id: string) => Promise<string | null> }).pathOf?.bind(repo);
    return filesMode && pathOf ? new NoteImageAssetStore(activeWorkspaceFs, pathOf, bucket) : bucket;
  };
  const paperImageStore = besideItsFile(paperRepository, new PaperImageStore(encryptedBlobStore, assetSession));
  const notePaths = { pathOf: (id: string) => noteFileLocator.pathOf(id) }; // the locator is built further down
  const vaultAssetStore = besideItsFile(notePaths, new VaultAssetStore(encryptedBlobStore, assetSession));
  const reportImageStore = besideItsFile(reportSectionRepository, new ReportImageStore(encryptedBlobStore, assetSession));
  const logImageStore = besideItsFile(logEntryRepository, new LogImageStore(encryptedBlobStore, assetSession));
  // Signs artifact paths on read. Nothing stores a signed URL: SigV4 caps one
  // at seven days, so a stored link is a link with a deadline.
  const experimentArtifactStore = new ExperimentArtifactStore(encryptedBlobStore, backend.session);
  const inkChunkStore = wireInkChunkStore(encryptedBlobStore, backend.session);

  const manageProject = backend.projectRepository;

  const manageTags = backend.tagRepository;

  const addPaper = new PrefetchingAddPaperUseCase({
    repository: paperRepository,
    clock: systemClock,
    ids: uuidIds,
  });

  const updatePaper = new UpdatePaperUseCase({
    repository: paperRepository,
    tags: manageTags,
    clock: systemClock,
  });

  const projectBibliographyCollection = backend.projectBibliographyCollection;

  const wiredIntegrations = wireIntegrations({
    projectContext,
    integrationsStore: backend.integrationsStore,
    manageSettings: backend.manageSettings,
    settingsRepository: backend.settingsRepository,
    paperRepository: paperRepository,
    manageTags,
    addPaper,
    projectBibliographyCollection,
  });
  const { bibliography, notifications, logSync, gitRead } = wiredIntegrations.registry;

  const { resolver, readerResolver } = createMetadataResolvers(backend.manageSettings, wiredIntegrations.bibliographyMetadataSource);
  const importPaper = new ImportPaperUseCase(resolver, addPaper, async (kind, value) =>
    (await loadCore()).parsePaperRef(kind, value),
  );

  const addLogEntry = logEntryRepository;

  // Writes go straight to the Rust-backed repositories; they own id, clock and
  // validation, so there is no TS use-case layer in between.
  const manageReportSection = reportSectionRepository;
  // A rename also rewrites [[Old]] links in the other notes.
  // Deleting a note moves its file (and ink pages) in the open folder to
  // `.weaveforge/trash`, or the next import offers it back. Found without
  // syncing: the row is already gone, so a sync could not write it.
  const noteFileLocator = new FolderInkNotes(activeWorkspaceFs, { run: (fn) => folderLock.run(fn) });
  const manageVaultPage = withDeleteTrashesFile(
    withRenameLinkRewrite(vaultPageRepository),
    { pathOf: (id) => noteFileLocator.pathOf(id), trash: trashDeletedNote },
    (message) => {
      logToApp({ level: "warn", source: "vault", message });
      showToast(message);
    },
  );
  const manageReadingList = new ManageReadingListUseCase({
    lists: readingListRepository,
    items: readingListItemRepository,
    clock: systemClock,
    ids: uuidIds,
  });

  const screenItems = new ScreenItemsUseCase({
    screening: backend.screeningRepository,
    clock: systemClock,
    ids: uuidIds,
  });

  const addRelation = new AddRelationUseCase({
    repository: backend.paperRelationRepository,
    clock: systemClock,
    ids: uuidIds,
  });

  const readerReferences = new ReaderReferencesFacade({
    lookup: new ReferenceLookupService(
      readerResolver,
      paperRepository,
      new IdbReferenceLookupCache(),
      undefined,
      async (ref) => {
        const cleanRaw = (ref.title || ref.raw || "").replace(/[()[\]]+/g, " ").replace(/\s+/g, " ").trim();
        const query = [cleanRaw, ref.authors[0], ref.year].filter(Boolean).join(" ").trim();
        if (query.length < 3) return null;
        const firstSurname = ref.authors[0]?.trim().split(/\s+/).pop()?.toLowerCase();
        const pickBest = (hits: Awaited<ReturnType<typeof searchLiterature>>["hits"]) => {
          if (hits.length === 0) return null;
          const match = hits.find((h) => {
            const yearOk = !ref.year || !h.year || Math.abs(h.year - ref.year) <= 1;
            const authorOk = !firstSurname || h.authors.some((a) => a.toLowerCase().includes(firstSurname));
            return yearOk && authorOk;
          });
          const best = match ?? hits[0]!;
          return {
            sourceId: best.sources[0] ?? "discover",
            metadata: {
              title: best.title,
              authors: best.authors,
              year: best.year,
              venue: best.venue,
              doi: best.doi,
              arxivId: best.arxivId,
              url: best.url,
              abstract: best.abstract,
            },
          };
        };
        // Resolve on the very first source that returns a matching hit (no waiting
        // for slower providers), and abort the remaining requests immediately.
        const controller = new AbortController();
        return new Promise((resolve) => {
          let settled = false;
          const done = (val: { metadata: PaperMetadata; sourceId: string } | null) => {
            if (settled) return;
            settled = true;
            controller.abort();
            resolve(val);
          };
          void searchLiterature({
            query,
            yearFrom: ref.year ? ref.year - 1 : undefined,
            limit: 6,
            timeoutMs: 5000,
            signal: controller.signal,
            onPartial: (partial) => {
              const found = pickBest(partial.hits);
              if (found) done(found);
            },
          })
            .then((res) => done(pickBest(res.hits)))
            .catch(() => done(null));
        });
      },
    ),
    actions: createReferenceActions({
      importPaper,
      addPaper,
      relations: addRelation,
    }),
  });
  const citationSources = wireCitationSources({
    manageSettings: backend.manageSettings,
    config: wiredIntegrations.config,
  });
  const linkCitations = new LinkCitationsUseCase(
    citationSources,
    paperRepository,
    backend.paperRelationRepository,
    addRelation,
  );
  const citationAlerts = new CheckCitationAlertsUseCase({
    papers: paperRepository,
    tracks: backend.citationAlertTrackRepository,
    sources: citationSources,
    logs: addLogEntry,
    notifications,
    clock: systemClock,
    getProjectId: pid,
    onError: reportCitationAlertError,
  });

  const fieldRepo = backend.paperFieldRepository;
  const managePaperFields = new ManagePaperFieldsUseCase({
    fields: fieldRepo,
    ids: uuidIds,
  });

  const manageExperiment = experimentRepository;

  const manageSharing = new ManageSharingUseCase({ repository: backend.shareRepository });
  const manageComments = new ManageCommentsUseCase({ repository: commentRepository });
  const shareLinkTokenHasher = new WebCryptoShareLinkTokenHasher();
  const shareLinkRepository =
    "db" in backend ? rustShareLinkRepository(backend.db) : null;
  const paperShareKeys = asPaperShareKeys(paperRepository);
  const createShareLink =
    shareLinkRepository &&
    new CreateShareLinkUseCase({
      shareLinks: shareLinkRepository,
      tokenHasher: shareLinkTokenHasher,
      ids: uuidIds,
      clock: systemClock,
      randomBytes,
    });
  const redeemShareLink =
    shareLinkRepository &&
    new RedeemShareLinkUseCase({
      shareLinks: shareLinkRepository,
      tokenHasher: shareLinkTokenHasher,
    });
  const manageShareLinks =
    shareLinkRepository && new ManageShareLinksUseCase({ shareLinks: shareLinkRepository });
  const revokeShareLink =
    shareLinkRepository &&
    new RevokeShareLinkUseCase({ shareLinks: shareLinkRepository });
  const pinSharedResource = new PinSharedResourceUseCase({
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const duplicateSharedPaper = new DuplicateSharedPaperUseCase({
    shares: backend.shareRepository,
    papers: paperRepository,
    addPaper,
  });
  const duplicateSharedVaultPage = new DuplicateSharedVaultPageUseCase({
    shares: backend.shareRepository,
    pages: vaultPageRepository,
    manageVaultPage,
    assets: vaultAssetStore,
  });

  const manageMilestone = milestoneRepository;
  // Was an object literal here; it was the only place that decided whether an
  // approved note proposal still applies, and it could not be tested without
  // wiring the whole container. The port it satisfies already existed in core.
  const aiPaperNotes = new AppendPaperNoteUseCase({
    papers: paperRepository,
    clock: systemClock,
  });
  // One push rule, shared with `PapersFacade.autoPush`: it used to be written out
  // in both places, and the copies disagreed about what a failed push means.
  const pushToZotero = new PushPaperToZoteroUseCase({
    papers: paperRepository,
    bibliography,
  });
  const importLocalZotero = new ImportLocalZoteroUseCase({
    papers: paperRepository,
    addPaper,
    manageTags,
    // Lazily, because the desktop bridge is only meaningful inside the shell.
    bridge: async () => (await import("@/lib/desktop/desktop-bridge")).desktop(),
    collection: localZoteroCollection(projectBibliographyCollection, pid),
  });
  const aiProposalExecutors = new AiProposalExecutorRegistry(
    GENERATED_MCP_PROPOSAL_EXECUTOR_FACTORY
      ? GENERATED_MCP_PROPOSAL_EXECUTOR_FACTORY({
          paperNotes: aiPaperNotes,
          vault: manageVaultPage,
          logs: addLogEntry,
          papers: paperRepository,
          updatePaper,
          paperFields: managePaperFields,
          addPaper,
          // Outcome dropped: the paper landed either way, so a failed push is neither
          // a conflict nor a failure of this accept.
          pushZotero: async (paper) => {
            await pushToZotero.execute(paper);
          },
          lists: manageReadingList,
          relations: addRelation,
          milestones: manageMilestone,
          experiments: manageExperiment,
          milestoneById: (id) => milestoneRepository.getById(id),
          experimentById: (id) => experimentRepository.getById(id),
          vaultPages: vaultPageRepository,
          reportSections: manageReportSection,
          reportSectionById: (id) => reportSectionRepository.getById(id),
          annotations: backend.readerAnnotationRepository,
        })
      : [],
  );

  const deletePaper = new DeletePaperUseCase({
    bibliography,
    updatePaper,
    papers: paperRepository,
  });
  const loadPapersScreen = new LoadPapersScreenUseCase({
    papers: paperRepository,
    lists: readingListRepository,
    listItems: readingListItemRepository,
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const loadExperimentsScreen = new LoadExperimentsScreenUseCase({
    experiments: experimentRepository,
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const loadVaultScreen = new LoadVaultScreenUseCase({
    pages: vaultPageRepository,
    lists: readingListRepository,
    listItems: readingListItemRepository,
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const loadReportScreen = new LoadReportScreenUseCase({
    sections: reportSectionRepository,
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const loadPlanScreen = new LoadPlanScreenUseCase({
    milestones: milestoneRepository,
    papers: paperRepository,
    experiments: experimentRepository,
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const loadReadingListsScreen = new LoadReadingListsScreenUseCase({
    lists: readingListRepository,
    papers: paperRepository,
    notes: vaultPageRepository,
    listItems: readingListItemRepository,
    pins: backend.libraryPinRepository,
    shares: backend.shareRepository,
  });
  const removeRelation = new RemoveRelationUseCase(backend.paperRelationRepository);

  const loadSharedWithMeScreen = new LoadSharedWithMeScreenUseCase({
    sharing: manageSharing,
    sharedReader: backend.sharedReader,
    members: backend.memberRepository,
    papers: paperRepository,
    experiments: experimentRepository,
    vaultPages: vaultPageRepository,
    readingLists: readingListRepository,
    receivedRelayNotes: backend.receivedRelayNotes ?? (async () => null),
    readSharedExperiment: backend.readSharedExperiment ?? (async () => null),
  });

  // Repositories, not facades: the screen facades return card projections that
  // drop note bodies, paper abstracts, and paper metadata.
  const workspace = new WorkspaceFacade({
    papers: paperRepository,
    vaultPages: vaultPageRepository,
    readingLists: readingListRepository,
    readingListItems: readingListItemRepository,
    reportSections: reportSectionRepository,
    experiments: experimentRepository,
    milestones: milestoneRepository,
    logEntries: logEntryRepository,
    relations: backend.paperRelationRepository,
    tags: backend.tagRepository,
    // Reader highlights: `list` is per-paper, so the index needs the
    // project-wide read that carries the paper and page on each row.
    readerAnnotations: { list: () => backend.readerAnnotationRepository.listForProject() },
    projectId: pid,
    filesMode,
  });

  // Registered once `workspace` exists: it closes over the facade, and
  // registering it near the top of this function was a `const` used above its
  // own declaration. The lifecycle holds the disposer, so a container that is
  // replaced takes its hook with it.
  lifecycle.registerReset(() => {
    projectContext.projectId = null;
    workspace.resetSnapshotBaseline();
    // The search index is a copy of the previous user's workspace — note titles,
    // note bodies, paper abstracts — held in memory for the life of the tab. The
    // container is not torn down on sign-out and the index has no owner check, so
    // without this the next person at this browser can rank-search the last
    // person's notes until something happens to rebuild it. Dropping it here
    // costs one rebuild on the next sign-in.
    search?.invalidate();
    // The API key lives only in memory, but "only in memory" has to include
    // "not across a sign-out" — the next person at this browser is not the one
    // who typed it.
    clearActiveProvider();
    closeFolder();
    // Leave the project's realtime channel. The reset nulls the project id but
    // nothing told the invalidator, so the private channel for the previous
    // project stayed joined until the next `watch()` — which, for a session
    // that ends here, never came.
    projectLww.dispose();
  });

  /**
   * The AI tool surface, as the deployment configured it.
   *
   * A tool allowlist may only ever narrow. Two states mean "no tools" — the
   * MCP plugin disabled, and a generated registry that selected nothing — and
   * both used to be passed as `undefined`, which the facade reads as "no
   * allowlist at all" and fills with every core tool. The empty list is passed
   * as an empty list so the surface can only be narrowed by configuration,
   * never widened by its absence.
   */
  const allowedAiTools = (
    GENERATED_MCP_ENABLED ? GENERATED_MCP_TOOL_NAMES : []
  ) as readonly AiToolName[];

  const container: AppContainer = {
    integrations: { bibliography, notifications, logSync, gitRead },
    backendConfig: backend.config,
    papers: new PapersFacade({
      load: loadPapersScreen,
      deletePaper,
      papers: paperRepository,
      manageTags,
      updatePaper,
      importPaper,
      addPaper,
      images: paperImageStore,
      citationAlerts,
      annotationPins: backend.annotationPinRepository,
      annotationQuotationTypes: backend.annotationQuotationTypeRepository,
      readerAnnotations: backend.readerAnnotationRepository,
      reportSections: reportSectionRepository,
    }),
    paperFields: new PaperFieldsFacade({
      paperFields: managePaperFields,
    }),
    libraryTidy: createLibraryTidy({ papers: paperRepository, updatePaper, resolver, backend, bibliography, newId: uuidIds.newId }),
    zotero: new ZoteroFacade({
      bibliography,
      pushToZotero,
      importLocalZotero,
      readerAnnotations: backend.readerAnnotationRepository,
      papers: paperRepository,
      manageTags,
      // Read at call time, not at wiring time: the key is only decryptable
      // once the user has unlocked, which is after the container is built.
      zoteroCredentials: async () => {
        const read = createCredentialReader(backend.manageSettings);
        const apiKey = await read("zotero", "apiKey");
        const library = await read("zotero", "library");
        return { ...(apiKey ? { apiKey } : {}), ...(library ? { library } : {}) };
      },
    }),
    graph: new GraphFacade({
      papers: paperRepository,
      notes: vaultPageRepository,
      sections: reportSectionRepository,
      relations: backend.paperRelationRepository,
      lists: readingListRepository,
      listItems: readingListItemRepository,
      experiments: experimentRepository,
      addRelation,
      linkCitations,
      removeRelation,
      manageTags,
      tags: backend.tagRepository,
      settings: backend.graphSettingsRepository,
    }),
    plan: new PlanFacade({
      load: loadPlanScreen,
      milestones: milestoneRepository,
      manageMilestone,
      notifications,
    }),
    logbook: new LogbookFacade({
      logEntries: logEntryRepository,
      addLogEntry,
      logSync,
      notifications,
      images: logImageStore,
      draftImagePage: (logEntryRepository as { draftImagePage?: () => string }).draftImagePage?.bind(logEntryRepository),
      readingMarks: backend.readerAnnotationRepository,
    }),
    report: new ReportFacade({
      load: loadReportScreen,
      sections: reportSectionRepository,
      manageReportSection,
      images: reportImageStore,
    }),
    ink: new InkFacade({
      chunks: inkChunkStore,
      assets: vaultAssetStore,
      bridge: desktop,
      hapticsOn: readInkHapticsOn,
      backup: backupInkNote,
      vocabulary: async () => {
        const [pages, papers] = await Promise.all([
          // Titles only — the projection is the right read, now that the port
          // requires it rather than leaving each caller a fallback to write.
          vaultPageRepository.listSummaries(),
          paperRepository.listSummaries(),
        ]);
        return [pages.map((page) => page.title), papers.map((paper) => paper.title)];
      },
    }),
    vault: new VaultFacade({
      load: loadVaultScreen,
      pages: vaultPageRepository,
      manageVaultPage,
      assets: vaultAssetStore,
      duplicateSharedPage: duplicateSharedVaultPage,
    }),
    collab: new CollabFacade({
      crdtStore: crdtUpdateStore,
      crdtSnapshotStore,
      db: backend.db,
      session: backend.session,
      projectId: pid,
      relay: collabRelay(backend),
      liveTypes: filesMode ? FILES_MODE_CRDT_TYPES : undefined,
    }),
    experiments: new ExperimentsFacade({
      load: loadExperimentsScreen,
      experiments: experimentRepository,
      papers: paperRepository,
      metrics: backend.metricRepository,
      manageExperiment,
      artifacts: experimentArtifactStore,
    }),
    dashboard: new DashboardFacade({
      layout: backend.dashboardLayoutRepository,
      projectId: pid,
      papers: paperRepository,
      sections: reportSectionRepository,
      milestones: milestoneRepository,
      experiments: experimentRepository,
      logEntries: logEntryRepository,
      relations: backend.paperRelationRepository,
      lists: readingListRepository,
      tags: backend.tagRepository,
      supervision: backend.supervisionRepository,
    }),
    settings: new SettingsFacade({
      settings: backend.manageSettings,
      preferences: backend.settingsRepository,
      releaseNotices: backend.releaseNoticesRepository,
      bibliography,
      projectBibliography: wiredIntegrations.projectBibliographyCollection,
      integrations: backend.integrationsStore,
      projectPrefs: backend.projectPrefs,
    }),
    aiAssistant: new AiAssistantFacade({
      papers: paperRepository,
      vaultPages: vaultPageRepository,
      readingLists: readingListRepository,
      logEntries: logEntryRepository,
      experiments: experimentRepository,
      milestones: milestoneRepository,
      proposals: aiProposalStore,
      isEncryptionUnlocked: () => true,
      newId: () => uuidIds.newId(),
      newRecordId: recordId,
      now: () => systemClock.nowIso(),
      allowedTools: allowedAiTools,
    }),
    aiProposals: new AiProposalFacade({
      proposals: aiProposalStore,
      audit: aiAuditStore,
      executors: aiProposalExecutors,
      newId: recordId,
      now: () => systemClock.nowIso(),
      revisionSources: {
        papers: paperRepository,
        vaultPages: vaultPageRepository,
        reportSections: reportSectionRepository,
        milestones: milestoneRepository,
        experiments: experimentRepository,
      },
    }),
    org: new OrgFacade({
      members: backend.memberRepository,
      provisioner: new HttpAccountProvisioner(backend.auth),
      supervision: backend.supervisionRepository,
      supervisionFeed: backend.supervisionFeed,
      labSnapshots: backend.labSnapshotRepository,
      milestones: backend.milestoneRepository,
      logs: backend.logEntryRepository,
      experiments: experimentRepository,
      reportSections: reportSectionRepository,
      countAiAccepted: () => aiAuditStore.countAccepted(),
    }),
    sharing: new SharingFacade({
      sharing: manageSharing,
      comments: manageComments,
      createShareLink: createShareLink ? keyedCreateShareLink(createShareLink, paperShareKeys) : null,
      redeemShareLink: redeemShareLink ?? null,
      manageShareLinks: manageShareLinks ? keyedManageShareLinks(manageShareLinks, paperShareKeys) : null,
      revokeShareLink: revokeShareLink ?? null,
      relayLinks: backend.relayLinks ?? null,
      session: backend.session,
      sharedReader: backend.sharedReader,
      members: backend.memberRepository,
      pinShared: pinSharedResource,
      duplicateSharedPaper,
      libraryPins: backend.libraryPinRepository,
      loadSharedWithMe: loadSharedWithMeScreen,
    }),
    projects: new ProjectsFacade({
      projects: backend.projectRepository,
      manageProject,
      context: projectContext,
      watchLww: (id) => {
        watchProjectChannel(projectLww, backend, id);
        if (id) backend.rekeyOldPaperShares?.();
      },
    }),
    auth: new AuthFacade({ auth: backend.auth }),
    sync: new SyncFacade({
      integrations: backend.integrationsStore,
      git: gitRead,
      manageExperiment,
    }),
    readerReferences,
    readingLists: new ReadingListsFacade({
      load: loadReadingListsScreen,
      lists: readingListRepository,
      listItems: readingListItemRepository,
      manageReadingList,
      screenItems,
    }),
    workspace,
    search: (search = new WorkspaceSearch({
      snapshot: () => workspace.snapshot(),
      projectId: pid,
      loadSettings: async () => (await backend.manageSettings.get()).search,
    })),
    integrationConfig: wiredIntegrations.config,
  };
  lifecycle.registerReset(() => container.aiProposals.forgetPending()); // the next user's queue, not ours

  return { container, projectLww, dispose: () => (lifecycle.dispose(), backend.dispose()) };
}
