import { LibraryTidyFacade } from "@/container/facades/library-tidy";
import type { IAuthService } from "@/features/auth/domain/parts";
import { MergePapersUseCase } from "@/features/papers/application/parts-1";
import { queuePaperPdfDownload } from "@/features/reader/application/parts-1";
import { describeRejection, responseError } from "@/lib/format-error";
import { BucketAssetStore } from "@/lib/parts-1";
import {
  clearProjectCacheHooks,
  configureProjectCacheHooks,
  invalidateAllRepoCaches,
  openAppDb,
  ProjectLwwInvalidator,
  REFERENCE_STORE,
  setActiveProjectIdForCache,
} from "@/lib/cache/parts-1";
import { registerSessionReset } from "@/lib/cache/parts";
import { logToApp } from "@/lib/error-report/app-log";
import { relayUrl } from "@/lib/parts";
import type { ProjectContext } from "@/lib/parts-2";
import { loadCore, readyCore } from "@/lib/rust-core";
import {
  type AddPaperDeps,
  AddPaperUseCase,
  type IAccountProvisioner,
  type IBlobFetcher,
  type ICurrentUserProvider,
  type IMetadataSource,
  type IPaperRepository,
  type IShareLinkTokenHasher,
  type Member,
  type MetadataResolver,
  type NewMemberInput,
  type NewPaperInput,
  type Paper,
  paperInputWithoutNulls,
  type PaperMetadata,
  type PaperRef,
  type UpdatePaperUseCase,
} from "@weaveforge/core";
import type { OpenAlexWork, ResourceType } from "@weaveforge/wasm";
import { type BackendConfig, readBackendConfig } from "../backend/parts";
import { wireNoAccountBackend } from "./no-account-file-backend";
import { isLocalMode } from "@/backend/providers/files/no-account-mode";
import type { PersonalBackend } from "./with-file-repositories";
import type { InkChunkStore } from "../features/ink/application/parts-1";
import type {
  ReferenceLookupCache,
  ResolvedReference,
} from "../features/reader/application/parts-2";
import type { IVaultAssetStore } from "../features/vault/domain/vault-assets";

// --- app-parts ---
// --- http-account-provisioner ---
/** The request body: the member is invited, so any password a caller passes stays here. */
function withoutPassword(input: NewMemberInput & { password?: unknown }): NewMemberInput {
  const { password: _ignored, ...body } = input;
  return body;
}
/**
 * Provisions accounts via our privileged server route (/api/admin/create-user), authenticated by the
 * caller's access token. The server invites by email; no password is sent.
 */

export class HttpAccountProvisioner implements IAccountProvisioner {
  constructor(
    private readonly auth: Pick<IAuthService, "getAccessToken">,
    private readonly endpoint = relayUrl("/api/admin/create-user"),
  ) {}

  async createMember(input: NewMemberInput): Promise<Member> {
    const token = await this.auth.getAccessToken();
    if (!token) throw new Error("You must be signed in to create accounts.");
    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(withoutPassword(input)),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      member?: Member;
      error?: string;
    };
    const reply = readyCore().createMemberReply(res.ok, Boolean(payload.member));
    if (reply.kind === "rejected") {
      throw responseError(res, payload.error, reply.fallback);
    }
    // The team and lab lists are memoized; the new member must show at once.
    invalidateAllRepoCaches();
    // Rust's `created` means ok and a truthy member, so this is set here.
    return payload.member as Member;
  }
}

// --- library-tidy ---
type MergeDeps = ConstructorParameters<typeof MergePapersUseCase>[0];

/** The library tidy-up, wired: every store that can point at a paper, in one place. */
export function createLibraryTidy(deps: {
  papers: IPaperRepository;
  updatePaper: UpdatePaperUseCase;
  resolver: Pick<MetadataResolver, "resolve">;
  newId: () => string;
  bibliography: MergeDeps["bibliography"];
  backend: {
    readerAnnotationRepository: MergeDeps["annotations"];
    annotationPinRepository: MergeDeps["pins"];
    annotationQuotationTypeRepository: MergeDeps["quotationTypes"];
    readingListItemRepository: MergeDeps["listItems"];
    paperFieldRepository: MergeDeps["fields"];
    paperRelationRepository: MergeDeps["relations"];
  };
}): LibraryTidyFacade {
  const { backend } = deps;
  return new LibraryTidyFacade({
    papers: deps.papers,
    updatePaper: deps.updatePaper,
    resolver: deps.resolver,
    mergePapers: new MergePapersUseCase({
      papers: deps.papers,
      annotations: backend.readerAnnotationRepository,
      pins: backend.annotationPinRepository,
      quotationTypes: backend.annotationQuotationTypeRepository,
      listItems: backend.readingListItemRepository,
      fields: backend.paperFieldRepository,
      relations: backend.paperRelationRepository,
      bibliography: deps.bibliography,
      newId: deps.newId,
    }),
  });
}

// --- openalex-metadata-source ---
export class OpenAlexMetadataSource implements IMetadataSource {
  readonly id = "openalex";
  constructor(
    private readonly fetchFn: typeof fetch = (...args) => fetch(...args),
    private readonly baseUrl = "https://api.openalex.org/works",
    private readonly mailto?: string,
    /** The user's OpenAlex key, read per call: it is only decryptable after unlock. */
    private readonly apiKey?: () => Promise<string | undefined>,
  ) {}

  supports(ref: PaperRef): boolean { return ref.kind === "bibliographic"; }

  async fetch(ref: PaperRef): Promise<PaperMetadata> {
    if (ref.kind !== "bibliographic") throw new Error("Expected a bibliographic reference");
    const core = await loadCore();
    const query = core.openAlexSearchQuery(ref.hints?.title ?? ref.value, this.mailto, await this.apiKey?.());
    const response = await this.fetchFn(`${this.baseUrl}?${query}`);
    if (!response.ok) throw new Error(`OpenAlex metadata failed: ${response.status}`);
    const body = await response.json() as { results?: OpenAlexWork[] };
    const works = body.results ?? [];
    const index = core.openAlexFirstMatch(ref.hints ?? {}, works);
    if (index === undefined) throw new Error("No sufficiently similar OpenAlex match");
    const work = works[index];
    if (work === undefined) throw new Error("No sufficiently similar OpenAlex match");
    return paperInputWithoutNulls(core.openAlexToMetadata(work));
  }
}

// --- prefetch-paper-pdf.use-case ---
/**
 * Adding a paper, with its PDF fetched in the background once there is a folder. Every add path goes
 * through {@link AddPaperUseCase}; a subclass because the use-case is injected as its own class.
 */
/** How a paper's PDF is asked for; injected so a test needs no container. */
export type PaperPdfPrefetcher = (paperId: string) => void;

export class PrefetchingAddPaperUseCase extends AddPaperUseCase {
  constructor(
    deps: AddPaperDeps,
    private readonly prefetch: PaperPdfPrefetcher = queuePaperPdfDownload,
  ) {
    super(deps);
  }

  /** The paper, then its PDF. A duplicate's PDF request is free: the store is checked first. */
  override async addManual(input: NewPaperInput): Promise<Paper> {
    const paper = await super.addManual(input);
    try {
      this.prefetch(paper.id);
    } catch {
      // The paper exists, which is what was asked for. A prefetch that cannot
      // even be queued is not a reason to fail the add: the reader resolves
      // the paper's source when it is opened, folder or no folder.
    }
    return paper;
  }
}

// --- reference-lookup-cache ---
/**
 * IndexedDB backing for `ReferenceLookupService`, so resolved entries survive a reload. Best-effort:
 * without IndexedDB it degrades to the in-memory map.
 */
export class IdbReferenceLookupCache implements ReferenceLookupCache {
  async get(key: string): Promise<ResolvedReference | undefined> {
    if (typeof indexedDB === "undefined") return undefined;
    try {
      const db = await openAppDb();
      return await new Promise<ResolvedReference | undefined>((resolve, reject) => {
        const tx = db.transaction(REFERENCE_STORE, "readonly");
        const req = tx.objectStore(REFERENCE_STORE).get(key);
        req.onsuccess = () => resolve((req.result as ResolvedReference | undefined) ?? undefined);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return undefined;
    }
  }

  async set(key: string, value: ResolvedReference): Promise<void> {
    if (typeof indexedDB === "undefined" || value.status === "pending") return;
    try {
      const db = await openAppDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(REFERENCE_STORE, "readwrite");
        // `inLibrary` is a live fact about this workspace, not about the
        // reference; it is re-checked on read, so only the metadata is kept.
        const stored: ResolvedReference = value.status === "resolved" ? { ...value, inLibrary: undefined } : value;
        tx.objectStore(REFERENCE_STORE).put(stored, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      /* best-effort */
    }
  }
}

// --- report-citation-alert-error ---
/** Logs a citation alert check or notification that failed for one paper. */
export function reportCitationAlertError(paperId: string, error: unknown): void {
  void loadCore()
    .then((core) => logToApp(core.citationAlertFailureLog(paperId, describeRejection(error))))
    .catch(() => {});
}

// --- routed-ink-chunk-store ---
/**
 * The folder store while a folder is open, the bucket otherwise, decided per call. `ready` holds calls
 * until the remembered folder is restored at launch, or early reads hit the empty bucket.
 */
export class RoutedInkChunkStore implements InkChunkStore {
  constructor(
    private readonly pick: () => InkChunkStore,
    private readonly ready: () => Promise<void> = () => Promise.resolve(),
  ) {}

  private async store() {
    await this.ready();
    return this.pick();
  }

  async read(noteId: string, chunkId: string) {
    return (await this.store()).read(noteId, chunkId);
  }
  async write(noteId: string, chunkId: string, bytes: Uint8Array) {
    return (await this.store()).write(noteId, chunkId, bytes);
  }
  async remove(noteId: string, chunkId: string) {
    return (await this.store()).remove(noteId, chunkId);
  }
  async list(noteId: string) {
    return (await this.store()).list(noteId);
  }
  async prepareNote(noteId: string, declared: readonly string[]) {
    await (await this.store()).prepareNote?.(noteId, declared);
  }
}

/**
 * Which ink store answers now. Desktop: folder only. Elsewhere: folder when open, else the bucket.
 */
export function inkChunkStoreFor(
  state: { folderOpen: boolean; desktop: boolean },
  stores: { folder: InkChunkStore; bucket: InkChunkStore; unavailable: InkChunkStore },
): InkChunkStore {
  if (!state.desktop) return state.folderOpen ? stores.folder : stores.bucket;
  return state.folderOpen ? stores.folder : stores.unavailable;
}

// --- vault-asset-store ---
/** Private vault image storage — `{userId}/{pageId}/{uuid}.{ext}`. */
export class VaultAssetStore extends BucketAssetStore implements IVaultAssetStore {
  constructor(blobs: IBlobFetcher, session: ICurrentUserProvider) {
    super("vault-assets", blobs, session);
  }
}

// --- web-crypto-token-hasher ---
export class WebCryptoShareLinkTokenHasher implements IShareLinkTokenHasher {
  async hash(token: Uint8Array): Promise<Uint8Array> {
    const bytes = new Uint8Array(token);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return new Uint8Array(digest);
  }
}

// --- wire-backend ---
/** The wiring result. `filesMode` is true only when personal data is served from the folder's files. */
export type WiredBackend = PersonalBackend & { filesMode: boolean };

/**
 * The personal-data file backend: the desktop folder over the vault bridge, or the
 * browser/Android OPFS folder. Org and sharing rows stay on PostgREST inside it.
 */
export type PersonalFileWiring = (
  config: BackendConfig,
  projectContext: { projectId: string | null },
  pid: () => string | null,
) => PersonalBackend;

export const NO_FILE_BACKEND_MESSAGE =
  "No workspace folder is wired: personal data is kept only in the folder's files, never on the server.";

export function wireBackend(
  config: BackendConfig = readBackendConfig(),
  projectContext = { projectId: null as string | null },
  pid: () => string | null = () => projectContext.projectId,
  personal?: PersonalFileWiring,
): WiredBackend {
  // 0.9.8: personal data is the folder's files on every platform. No account wires the
  // open folder; an account wires the folder its container hands in. There is no
  // PostgREST personal backend to fall back to, so a missing wiring fails closed.
  if (isLocalMode() && config.provider === "postgrest") return { ...wireNoAccountBackend(config, projectContext, pid), filesMode: true };
  switch (config.provider) {
    case "postgrest": {
      if (!personal) throw new Error(NO_FILE_BACKEND_MESSAGE);
      return { ...personal(config, projectContext, pid), filesMode: true };
    }
    // `postgres` selects the server-side blob registry (storage/server/blob-api.ts),
    // never a browser data layer: these repositories reach the database over
    // PostgREST, which a connection string cannot replace. Point them at your own
    // database with NEXT_PUBLIC_DATA_URL instead — see docs/running/backend.md.
    default:
      throw new Error(
        `Backend provider "${config.provider}" has no browser data layer. Set NEXT_PUBLIC_BACKEND_PROVIDER=postgrest, ` +
          "and NEXT_PUBLIC_DATA_URL to your PostgREST.",
      );
  }
}

// --- lifecycle ---
/**
 * Everything a container registers, and the way to release it. `bootstrap.ts` rebuilds the container
 * on backend/storage change; without disposal each generation leaked caches, reset hooks and channels.
 */
export interface ContainerLifecycle {
  /** The peer-invalidation channel and local invalidation entry point. */
  readonly projectLww: ProjectLwwInvalidator;
  /** Install the write hook and start collecting disposers. Must run before `wireBackend`. */
  installHooks(onWrite: (resourceType?: ResourceType) => void): void;
  /** Register the sign-out reset, once everything it closes over exists. */
  registerReset(reset: () => void): void;
  /** Release every registration, the reset hook, the channel, and the hooks. */
  dispose(): void;
}

export function createContainerLifecycle(
  projectContext: ProjectContext,
  pid: () => string | null,
): ContainerLifecycle {
  const projectLww = new ProjectLwwInvalidator();
  setActiveProjectIdForCache(pid);
  const disposers: Array<() => void> = [];

  return {
    projectLww,

    installHooks(onWrite) {
      configureProjectCacheHooks({
        onWrite,
        // The cache used to be handed to the invalidator, which held it in a Set
        // nothing ever read. What matters is the way back out.
        register: (_cache, dispose) => disposers.push(dispose),
      });
    },

    registerReset(reset) {
      disposers.push(registerSessionReset(reset));
    },

    dispose() {
      clearProjectCacheHooks();
      for (const release of disposers) release();
      disposers.length = 0;
      projectLww.dispose();
      projectContext.projectId = null;
    },
  };
}

// --- rebuild-slot ---
export { createRebuildSlot, type RebuildSlot } from "./rebuild-slot";
