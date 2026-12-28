import { readyCore } from "@/lib/rust-core";
import type {
  AiEvidence,
  Experiment,
  IExperimentRepository,
  ILogEntryRepository,
  IMilestoneRepository,
  IPaperRepository,
  IReadingListRepository,
  IVaultPageRepository,
  LogEntry,
  Milestone,
  Paper,
  ReadingList,
  VaultPage,
} from "@weaveforge/core";
import {
  AI_TOOL_NAMES,
  CreateAiSessionGrantUseCase,
  CreateAiProposalDraftUseCase,
  type AiAccessSettings,
  type AiActiveSession,
  type AiRetrievedExcerpt,
  type AiRetrievalDocument,
  type AiProposalKind,
  type AiResourceType,
  type AiWorkspaceSource,
  type AiToolName,
  type IAiProposalStore,
} from "@weaveforge/core";
import {
  ensureRelay as ensureRelayLoop,
  runningRelays as listRunningRelays,
  stopAllRelays as stopEveryRelay,
  stopRelay as stopRelayLoop,
} from "@/features/ai-assistant/infrastructure/mcp-relay-manager";
import {
  clearPersistedMcpSessions,
  loadPersistedMcpSessions,
  savePersistedMcpSessions,
  type PersistedMcpSession,
} from "@/features/ai-assistant/infrastructure/mcp-session-store";
import {
  ByokModelConversation,
  PROVIDER_PRESETS,
  type ProviderApi as ByokProviderApi,
  type ProviderDescriptor as ByokProviderDescriptor,
} from "@/features/ai-assistant/infrastructure/byok-model-conversation";

/**
 * The bring-your-own-key surface, as the settings panel sees it.
 *
 * The panel needs three things from the AI feature: the list of starting points,
 * a way to build a client for a chosen endpoint, and the wire-format type. All
 * three used to come from `features/ai-assistant/infrastructure/`, which is the
 * panel knowing which transport the feature happens to speak. Re-exported here
 * so the panel asks the container instead.
 */
export { PROVIDER_PRESETS };
export type ProviderApi = ByokProviderApi;
export type ProviderDescriptor = ByokProviderDescriptor;

export interface AiSourceOption extends AiWorkspaceSource {
  category: string;
}

interface StoredZoteroEntry {
  key?: string;
  kind?: "annotation" | "note";
  text?: string;
  comment?: string;
  color?: string;
  tags?: string[];
}

/** Draft kinds that change an existing paper; their approval checks the paper's revision. */
const PAPER_EDIT_KINDS: ReadonlySet<AiProposalKind> = new Set(["append_paper_note", "paper_update", "paper_field_value"]);

type AiAccessPolicyInstance = InstanceType<ReturnType<typeof readyCore>["AiAccessPolicy"]>;
const cachedPolicies = new WeakMap<AiAssistantFacade, AiAccessPolicyInstance>();

/** Browser-local grant manager. Sessions intentionally disappear on reload/sign-out. */
export class AiAssistantFacade {
  private readonly sessions = new Map<string, AiActiveSession>();
  private readonly createGrant = new CreateAiSessionGrantUseCase();
  private get policy(): AiAccessPolicyInstance {
    let policy = cachedPolicies.get(this);
    if (!policy) {
      policy = new (readyCore().AiAccessPolicy)();
      cachedPolicies.set(this, policy);
    }
    return policy;
  }
  private readonly createProposal: CreateAiProposalDraftUseCase;

  constructor(
    private readonly deps: {
      papers: IPaperRepository;
      vaultPages: IVaultPageRepository;
      readingLists: IReadingListRepository;
      logEntries: ILogEntryRepository;
      experiments: IExperimentRepository;
      milestones: IMilestoneRepository;
      proposals: IAiProposalStore;
      isEncryptionUnlocked: () => boolean;
      newId: () => string;
      /** Ids of proposals, which name their folder files; `newId` when left out. */
      newRecordId?: () => string;
      now: () => string;
      /** Deployment MCP allowlist; falls back to core AI_TOOL_NAMES when omitted. */
      allowedTools?: readonly AiToolName[];
    },
  ) {
    this.createProposal = new CreateAiProposalDraftUseCase({
      policy: this.policy, proposals: deps.proposals, clock: { nowIso: deps.now },
    });
  }

  async listSourceOptions(): Promise<readonly AiSourceOption[]> {
    return this.sourceOptionsFrom(await this.loadWorkspace());
  }

  /** Every repository the assistant can read, loaded once per request. */
  private async loadWorkspace() {
    const [papers, vaultPages, readingLists, logEntries, experiments, milestones] = await Promise.all([
      this.deps.papers.list(),
      this.deps.vaultPages.list(),
      this.deps.readingLists.list(),
      this.deps.logEntries.list(),
      this.deps.experiments.list(),
      this.deps.milestones.list(),
    ]);
    return { papers, vaultPages, readingLists, logEntries, experiments, milestones };
  }

  private sourceOptionsFrom(
    { papers, vaultPages, readingLists, logEntries, experiments, milestones }: Awaited<ReturnType<AiAssistantFacade["loadWorkspace"]>>,
  ): AiSourceOption[] {
    const source = (resourceType: AiResourceType, resourceId: string, label: string, category: string, href?: string): AiSourceOption => ({
      sourceId: `${resourceType}:${resourceId}`,
      resourceType,
      resourceId,
      label,
      category,
      href,
    });
    return [
      ...papers.map((paper) => source("paper", paper.id, paper.title, "Papers", `/papers?paper=${encodeURIComponent(paper.id)}`)),
      ...papers.filter((paper) => Boolean(paper.summary?.trim())).map((paper) =>
        source("paper_note", paper.id, `${paper.title} — paper note`, "Paper notes", `/papers?paper=${encodeURIComponent(paper.id)}#paper-note`)),
      ...papers.flatMap((paper) => this.zoteroEntries(paper).map((entry, index) =>
        source(
          entry.kind === "note" ? "zotero_note" : "zotero_annotation",
          this.zoteroResourceId(paper.id, entry, index),
          `${paper.title} — Zotero ${entry.kind === "note" ? "note" : "annotation"}`,
          "Zotero annotations and notes",
          `/papers?paper=${encodeURIComponent(paper.id)}#zotero-${encodeURIComponent(entry.key ?? `${entry.kind ?? "annotation"}-${index}`)}`,
        ))),
      ...readingLists.map((list) => source("reading_list", list.id, list.name, "Reading lists", `/lists?list=${encodeURIComponent(list.id)}`)),
      ...vaultPages.map((page) => source("vault_page", page.id, page.title, "Notes", `/notes?page=${encodeURIComponent(page.id)}`)),
      ...logEntries.map((entry) => source("log_entry", entry.id, `${entry.entryDate} ${entry.kind}`, "Logbook", `/log`)),
      ...experiments.map((experiment) => source("experiment", experiment.id, experiment.name, "Experiments", `/experiments?focus=${encodeURIComponent(experiment.id)}`)),
      ...milestones.map((milestone) => source("milestone", milestone.id, milestone.title, "Milestones", `/plan`)),
    ];
  }

  async startSession(input: {
    workspaceName: string;
    sourceIds: readonly string[];
    settings: AiAccessSettings;
    proposalCapabilities: readonly AiProposalKind[];
    ttlMinutes?: number;
  }): Promise<AiActiveSession> {
    const options = await this.listSourceOptions();
    const byId = new Map(options.map((option) => [option.sourceId, option]));
    const sources = input.sourceIds.map((sourceId) => {
      const source = byId.get(sourceId);
      if (!source) throw new Error("One or more selected sources are no longer available.");
      return source;
    });
    const session = this.createGrant.execute({
      id: this.deps.newId(),
      workspaceName: input.workspaceName,
      sources,
      settings: input.settings,
      encryptionUnlocked: this.deps.isEncryptionUnlocked(),
      now: this.deps.now(),
      ttlMs: input.ttlMinutes == null ? undefined : input.ttlMinutes * 60_000,
      // `?? AI_TOOL_NAMES`, not `?.length ? … : …`: the three states are
      // distinct and the empty one is a decision, not an absence. A deployment
      // whose generated registry is empty has configured *no* tools, and the
      // fallback used to hand it every core tool instead — widening the surface
      // exactly when the operator had narrowed it to nothing. `undefined` is
      // reserved for callers that genuinely have no allowlist to express (tests,
      // and any container built before this was wired).
      allowedTools: this.deps.allowedTools ?? AI_TOOL_NAMES,
      proposalCapabilities: input.proposalCapabilities,
    });
    this.sessions.set(session.grant.id, session);
    return session;
  }

  /**
   * Repopulate the in-memory session Map from persisted grants after a reload.
   * Expired or (once locked) all grants are dropped by listActiveSessions.
   */
  restoreActiveSessions(sessions: readonly AiActiveSession[]): void {
    if (!this.deps.isEncryptionUnlocked()) return;
    const nowMs = Date.parse(this.deps.now());
    for (const session of sessions) {
      if (Date.parse(session.grant.expiresAt) > nowMs) this.sessions.set(session.grant.id, session);
    }
  }

  listActiveSessions(now = this.deps.now()): readonly AiActiveSession[] {
    if (!this.deps.isEncryptionUnlocked()) {
      this.sessions.clear();
      return [];
    }
    const nowMs = Date.parse(now);
    for (const [id, session] of this.sessions) {
      if (Date.parse(session.grant.expiresAt) <= nowMs) this.sessions.delete(id);
    }
    return [...this.sessions.values()].sort((a, b) => a.grant.expiresAt.localeCompare(b.grant.expiresAt));
  }

  revokeSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  revokeAll(): void {
    this.sessions.clear();
  }

  /**
   * Relay lifecycle, and the session-scoped store that survives a reload.
   *
   * The settings panel used to import both registries directly, which is the
   * panel knowing how an MCP session is kept alive rather than asking for one.
   * They are pass-throughs on purpose: the relay registry deliberately lives
   * outside React so the poll loop outlives the modal, and re-implementing that
   * here would change when a relay stops. Storage-independent, so nothing about
   * the encryption of the persisted record changes either.
   */
  ensureRelay(sessionId: string, secret: string, settings: AiAccessSettings): void {
    ensureRelayLoop(sessionId, secret, settings);
  }

  stopRelay(sessionId: string): void {
    stopRelayLoop(sessionId);
  }

  stopAllRelays(): void {
    stopEveryRelay();
  }

  /** Secret + settings for each running relay, for re-persisting the session set. */
  runningRelays(): { sessionId: string; secret: string; settings: AiAccessSettings }[] {
    return listRunningRelays();
  }

  loadPersistedSessions(): Promise<PersistedMcpSession[]> {
    return loadPersistedMcpSessions();
  }

  savePersistedSessions(list: readonly PersistedMcpSession[]): Promise<void> {
    return savePersistedMcpSessions(list);
  }

  clearPersistedSessions(): Promise<void> {
    return clearPersistedMcpSessions();
  }

  /**
   * A browser-direct client for one bring-your-own-key endpoint.
   *
   * Constructed here rather than in the panel so the panel never names the
   * transport class — only the descriptor it already has to collect from the
   * reader. The key stays in memory for the life of the returned object, which
   * is the panel's own scope; nothing about that changes by being built here.
   */
  createByokConversation(descriptor: ProviderDescriptor, apiKey: string): ByokModelConversation {
    return new ByokModelConversation(descriptor, apiKey);
  }

  /**
   * Runs in the unlocked browser. The returned text is intentionally bounded
   * and is the only content a future MCP bridge may disclose to Codex.
   */
  async searchWorkspace(input: {
    sessionId: string;
    query: string;
    settings: AiAccessSettings;
    limit?: number;
  }): Promise<readonly AiRetrievedExcerpt[]> {
    const session = this.requireActiveSession(input.sessionId);
    const docs = await this.readGrantedDocuments(session, input.settings, "search_workspace");
    return readyCore().retrieveAiExcerpts(docs, input.query, { limit: input.limit });
  }

  async getSourceExcerpt(input: {
    sessionId: string;
    sourceId: string;
    settings: AiAccessSettings;
  }): Promise<AiRetrievalDocument | null> {
    const session = this.requireActiveSession(input.sessionId);
    const docs = await this.readGrantedDocuments(session, input.settings, "get_source_excerpt");
    const document = docs.find((candidate) => candidate.source.sourceId === input.sourceId);
    return document ? { ...document, text: boundedMcpExcerpt(document.text) } : null;
  }

  async getWorkspaceOutline(input: { sessionId: string; settings: AiAccessSettings }): Promise<readonly AiWorkspaceSource[]> {
    const session = this.requireActiveSession(input.sessionId);
    const readable = this.readableSources(session, input.settings, this.sourceOptionsFrom(await this.loadWorkspace()));
    const effectiveSession: AiActiveSession = { ...session, grant: { ...session.grant, readable } };
    for (const source of readable) {
      this.assertReadable(effectiveSession, input.settings, source, "get_workspace_outline");
    }
    return readable;
  }

  /** Persist a typed encrypted draft. This is the only live MCP proposal surface. */
  async proposeDraft(input: {
    sessionId: string; settings: AiAccessSettings; kind: AiProposalKind; tool: AiToolName;
    content: string; payload: Record<string, unknown>; resourceId?: string; resourceType?: AiResourceType;
    expectedRevision?: string; evidence?: readonly AiEvidence[];
  }): Promise<{ status: "requires_review"; proposalId: string; kind: AiProposalKind; message: string }> {
    const session = this.requireActiveSession(input.sessionId);
    // MCP agents never see a paper's revision; without one, approving a stale
    // paper edit would overwrite the user's later edits, so stamp the current one.
    let expectedRevision = input.expectedRevision;
    if (!expectedRevision && PAPER_EDIT_KINDS.has(input.kind)) {
      const paper = input.resourceId ? await this.deps.papers.getById(input.resourceId) : null;
      if (!paper) throw new Error("This paper does not exist, so no edit to it can be drafted.");
      expectedRevision = paper.updatedAt;
    }
    const recordId = this.deps.newRecordId ?? this.deps.newId;
    const proposal = await this.createProposal.execute({
      id: recordId(), kind: input.kind, tool: input.tool,
      resourceId: input.resourceId ?? recordId(), resourceType: input.resourceType,
      content: input.content, payload: input.payload, expectedRevision,
      evidence: input.evidence, settings: input.settings, grant: session.grant,
      encryptionUnlocked: this.deps.isEncryptionUnlocked(), now: this.deps.now(),
    });
    return { status: "requires_review", proposalId: proposal.id, kind: proposal.kind, message: "Draft saved securely. Review and approve it in WeaveForge before anything changes." };
  }


  /** Build and persist a review-only Zotero import. It never reads credentials. */
  async proposeZoteroImport(input: {
    sessionId: string; settings: AiAccessSettings; title: string; authors?: readonly string[];
    doi?: string; url?: string; year?: string | number; abstract?: string;
  }): Promise<{ status: "requires_review"; proposalId: string; kind: AiProposalKind; message: string }> {
    const title = input.title.trim();
    if (!title) throw new Error("A Zotero proposal needs a title.");
    const item = {
        itemType: "journalArticle", title,
        creators: (input.authors ?? []).map((name) => ({ name: name.trim(), creatorType: "author" })).filter((creator) => creator.name),
        DOI: input.doi?.trim() || undefined, url: input.url?.trim() || undefined,
        date: input.year == null ? undefined : String(input.year), abstractNote: input.abstract?.trim() || undefined,
    };
    return this.proposeDraft({ sessionId: input.sessionId, settings: input.settings, kind: "zotero_import", tool: "suggest_zotero_import", content: `Import “${title}” into Zotero`, payload: { title, authors: input.authors ?? [], doi: input.doi, url: input.url, year: input.year, abstract: input.abstract, item } });
  }

  private requireActiveSession(sessionId: string): AiActiveSession {
    const session = this.sessions.get(sessionId);
    if (!session || !this.deps.isEncryptionUnlocked() || Date.parse(session.grant.expiresAt) <= Date.parse(this.deps.now())) {
      this.sessions.delete(sessionId);
      throw new Error("Open WeaveForge and unlock encryption to access this workspace.");
    }
    return session;
  }

  private assertReadable(session: AiActiveSession, settings: AiAccessSettings, source: AiWorkspaceSource, tool: AiToolName): void {
    const decision = this.policy.evaluate({
      settings,
      grant: session.grant,
      encryptionUnlocked: this.deps.isEncryptionUnlocked(),
      now: this.deps.now(),
      tool,
      resourceType: source.resourceType,
      resourceId: source.resourceId,
    });
    if (!decision.allowed) throw new Error(`AI source access denied: ${decision.reason}`);
  }

  private async readGrantedDocuments(session: AiActiveSession, settings: AiAccessSettings, tool: AiToolName): Promise<readonly AiRetrievalDocument[]> {
    const workspace = await this.loadWorkspace();
    const { papers, vaultPages, readingLists, logEntries, experiments, milestones } = workspace;
    const byId = <T extends { id: string }>(items: readonly T[]) => new Map(items.map((item) => [item.id, item]));
    const indexes = {
      papers: byId(papers), vaultPages: byId(vaultPages), readingLists: byId(readingLists),
      logEntries: byId(logEntries), experiments: byId(experiments), milestones: byId(milestones),
      zoteroEntries: new Map(papers.flatMap((paper) => this.zoteroEntries(paper).map((entry, index) =>
        [this.zoteroResourceId(paper.id, entry, index), { paper, entry }]))),
    };
    const readable = this.readableSources(session, settings, this.sourceOptionsFrom(workspace));
    const effectiveSession: AiActiveSession = { ...session, grant: { ...session.grant, readable } };
    return readable.flatMap((source) => {
      this.assertReadable(effectiveSession, settings, source, tool);
      const text = this.sourceText(source, indexes);
      if (!text) return [];
      return [{ source: { ...source, label: source.label ?? source.sourceId }, text }];
    });
  }

  /** Re-evaluate auto-inclusion at request time; never add a disabled category. */
  private readableSources(
    session: AiActiveSession,
    settings: AiAccessSettings,
    sourceOptions: readonly AiSourceOption[],
  ): readonly AiWorkspaceSource[] {
    const dynamicCategories = new Set(settings.autoIncludeNewSourceCategories ?? []);
    return [
      ...session.grant.readable,
      ...sourceOptions.filter((source) => dynamicCategories.has(readyCore().aiReadCategoryForResource(source.resourceType))
        && settings.readCategories.includes(readyCore().aiReadCategoryForResource(source.resourceType))
        && !session.grant.readable.some((granted) => granted.sourceId === source.sourceId)),
    ];
  }

  private sourceText(
    source: AiWorkspaceSource,
    indexes: {
      papers: Map<string, Paper>;
      vaultPages: Map<string, VaultPage>;
      readingLists: Map<string, ReadingList>;
      logEntries: Map<string, LogEntry>;
      experiments: Map<string, Experiment>;
      milestones: Map<string, Milestone>;
      zoteroEntries: Map<string, { paper: Paper; entry: StoredZoteroEntry }>;
    },
  ): string | null {
    const paper = indexes.papers.get(source.resourceId);
    if (source.resourceType === "paper" && paper) return [paper.title, paper.authors.join(", "), paper.year, paper.venue, paper.abstract, paper.status, paper.tags.join(" ")].filter(Boolean).join("\n");
    if (source.resourceType === "paper_note" && paper?.summary?.trim()) return paper.summary;
    const zotero = indexes.zoteroEntries.get(source.resourceId);
    if ((source.resourceType === "zotero_annotation" || source.resourceType === "zotero_note") && zotero) {
      return [zotero.paper.title, zotero.entry.text, zotero.entry.comment, zotero.entry.tags?.join(" ")].filter(Boolean).join("\n");
    }
    const list = indexes.readingLists.get(source.resourceId);
    if (source.resourceType === "reading_list" && list) return [list.name, list.description].filter(Boolean).join("\n");
    const vault = indexes.vaultPages.get(source.resourceId);
    if (source.resourceType === "vault_page" && vault) return [vault.title, vault.body].filter(Boolean).join("\n\n");
    const log = indexes.logEntries.get(source.resourceId);
    if (source.resourceType === "log_entry" && log) return `${log.entryDate} ${log.kind}\n${log.body}`;
    const experiment = indexes.experiments.get(source.resourceId);
    if (source.resourceType === "experiment" && experiment) return [experiment.name, experiment.hypothesis, experiment.status, experiment.resultNote, JSON.stringify(experiment.config), JSON.stringify(experiment.metrics)].filter(Boolean).join("\n");
    const milestone = indexes.milestones.get(source.resourceId);
    if (source.resourceType === "milestone" && milestone) return [milestone.title, milestone.description, milestone.status, milestone.targetDate, milestone.dependencies.map((item) => item.label ?? item.refId).filter(Boolean).join(", "), milestone.compute.map((item) => [item.resource, item.count, item.hours, item.notes].filter(Boolean).join(" ")).join("\n")].filter(Boolean).join("\n");
    return null;
  }

  private zoteroEntries(paper: Paper): StoredZoteroEntry[] {
    const entries = paper.metadata?.["annotations"];
    return Array.isArray(entries) ? entries.filter((entry): entry is StoredZoteroEntry =>
      Boolean(entry) && typeof entry === "object" && (typeof entry.text === "string" || typeof entry.comment === "string"),
    ) : [];
  }

  private zoteroResourceId(paperId: string, entry: StoredZoteroEntry, index: number): string {
    return `${paperId}:${entry.key ?? `${entry.kind ?? "annotation"}-${index}`}`;
  }
}

/** MCP never receives an unbounded source body, even after explicit approval. */
function boundedMcpExcerpt(text: string, maxChars = 2_000): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length <= maxChars ? normalized : `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}
