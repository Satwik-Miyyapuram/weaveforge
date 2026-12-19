/**
 * Settings-backed repositories (0.9.7 L3): the per-user and per-project
 * preferences that were rows in the local database now live in
 * `.weaveforge/settings.json`. Laws in test/file-settings-repos.test.ts.
 *
 * The dashboard, graph, Zotero collection, sync and quotation-type settings of a
 * project live in the project's own settings file (0.9.15, project-settings.ts).
 *
 * Keys in the workspace settings file:
 * - `integrationSettings`: the non-secret integration fields, per provider.
 * - `zoteroLibrary`, `disclaimer` (`{ acceptedAt, version }`), `appearance`,
 *   `aiAccess`, `search`, `releaseNoticeSeen`: the user settings.
 *
 * Integration secrets (`zoteroApiKey`, `semanticScholarKey`, and secret-named
 * fields inside `integrations`) never reach the file: they go through a
 * `SecretsStore` (the OS keychain).
 */
import {
  CURRENT_DISCLAIMER_VERSION,
  type AnnotationQuotationType,
  type DashboardLayout,
  type GraphPersistedState,
  type IAnnotationQuotationTypeRepository,
  type IDashboardLayoutRepository,
  type IGraphSettingsRepository,
  type IProjectBibliographyCollectionStore,
  type ISettingsRepository,
  type QuotationType,
  type SaveAnnotationQuotationTypeInput,
  type SettingsMetadata,
  type UserAppearance,
  type UserSettings,
} from "@weaveforge/core";
import type { IIntegrationsStore, Integration, SyncProvider } from "@/features/sync/domain/parts";
import { DEFAULT_GIT_BRANCH } from "@/features/sync/domain/parts";
import type { Secrets, SecretsStore, SettingsWrites } from "@/features/settings/infrastructure/parts";
import { typedCore } from "@/lib/rust-core";
import type { SettingsSection } from "./file-tag-repo";
import { assertNoSecret, isSecretValueKey } from "./file-settings-section";
import { paperSlot, type ProjectSettings } from "./project-settings";
import type { RootLike } from "./file-entity-store";
import type { ProjectPrefName, ProjectPrefs } from "@/lib/project-prefs";

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** A copy, so a caller mutating what it saved or read cannot change the stored value. */
function clone<T>(v: T): T {
  return structuredClone(v);
}

type Integrations = Record<string, Record<string, string>>;

/** Secret-named fields go to the secrets store; the rest (e.g. a zotero library) go to the file. */
function splitIntegrations(all: Integrations): { secret: Integrations; plain: Integrations } {
  const secret: Integrations = {};
  const plain: Integrations = {};
  for (const [provider, fields] of Object.entries(all)) {
    for (const [name, value] of Object.entries(fields)) {
      const bag = isSecretValueKey(name) ? secret : plain;
      (bag[provider] ??= {})[name] = value;
    }
  }
  return { secret, plain };
}

/** Merges the file part and the secrets part per provider; undefined when neither holds anything. */
function mergeIntegrations(plain: Integrations | undefined, secret: Integrations | undefined): Integrations | undefined {
  if (!plain && !secret) return undefined;
  const out: Integrations = {};
  for (const source of [plain, secret]) {
    for (const [provider, fields] of Object.entries(source ?? {})) out[provider] = { ...out[provider], ...fields };
  }
  return out;
}

/**
 * One save over the stored fields, per provider and per field: undefined keeps the stored value, "" deletes
 * it, anything else sets it. A provider left with no fields is dropped.
 */
function applyFields(stored: Integrations | undefined, incoming: Integrations): Integrations {
  const out: Integrations = {};
  for (const [provider, fields] of Object.entries(stored ?? {})) out[provider] = { ...fields };
  for (const [provider, fields] of Object.entries(incoming)) {
    for (const [name, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (value === "") {
        const bag = out[provider];
        if (bag) delete bag[name];
        continue;
      }
      (out[provider] ??= {})[name] = value;
    }
  }
  for (const provider of Object.keys(out)) {
    if (Object.keys(out[provider] ?? {}).length === 0) delete out[provider];
  }
  return out;
}

export class FileDashboardLayoutRepository implements IDashboardLayoutRepository {
  constructor(private readonly projects: ProjectSettings) {}

  async get(projectId: string): Promise<DashboardLayout | null> {
    const raw = await this.projects.get(projectId, ["dashboard"]);
    return isObject(raw) ? (raw as unknown as DashboardLayout) : null;
  }

  save(projectId: string, layout: DashboardLayout): Promise<void> {
    return this.projects.set(projectId, ["dashboard"], clone(layout));
  }
}

export class FileGraphSettingsRepository implements IGraphSettingsRepository {
  constructor(private readonly projects: ProjectSettings) {}

  async get(projectId: string): Promise<GraphPersistedState | null> {
    const raw = await this.projects.get(projectId, ["graph"]);
    return isObject(raw) ? (raw as unknown as GraphPersistedState) : null;
  }

  save(projectId: string, state: GraphPersistedState): Promise<void> {
    return this.projects.set(projectId, ["graph"], clone(state));
  }
}

const QUOTATION_TYPES: readonly QuotationType[] = ["direct", "paraphrase", "summary"];

/** Quotation types live in the paper's project, under the paper's key there (`paperSlot`). */
export class FileQuotationTypeRepository implements IAnnotationQuotationTypeRepository {
  constructor(
    private readonly projects: ProjectSettings,
    private readonly active: RootLike,
  ) {}

  async save({ paperId, annotationKey, quotationType }: SaveAnnotationQuotationTypeInput): Promise<AnnotationQuotationType> {
    const now = new Date().toISOString();
    const { project, key } = paperSlot(paperId, this.active);
    const stored = await this.projects.get(project, ["quotationTypes", key, annotationKey]);
    const createdAt = isObject(stored) && typeof stored.createdAt === "string" ? stored.createdAt : now;
    await this.projects.set(project, ["quotationTypes", key, annotationKey], { type: quotationType, createdAt, updatedAt: now });
    return { id: `${paperId}:${annotationKey}`, paperId, annotationKey, quotationType, createdAt, updatedAt: now };
  }

  async remove(paperId: string, annotationKey: string): Promise<void> {
    const { project, key } = paperSlot(paperId, this.active);
    if ((await this.projects.get(project, ["quotationTypes", key, annotationKey])) !== undefined) {
      await this.projects.set(project, ["quotationTypes", key, annotationKey], undefined);
    }
  }

  /** In file order; an entry with an unknown kind is skipped but kept. */
  async listForPaper(paperId: string): Promise<AnnotationQuotationType[]> {
    const { project, key } = paperSlot(paperId, this.active);
    const raw = await this.projects.get(project, ["quotationTypes", key]);
    if (!isObject(raw)) return [];
    const out: AnnotationQuotationType[] = [];
    for (const [annotationKey, entry] of Object.entries(raw)) {
      if (!isObject(entry) || !QUOTATION_TYPES.includes(entry.type as QuotationType)) continue;
      out.push({
        id: `${paperId}:${annotationKey}`,
        paperId,
        annotationKey,
        quotationType: entry.type as QuotationType,
        createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
      });
    }
    return out;
  }
}

export class FileBibliographyCollectionStore implements IProjectBibliographyCollectionStore {
  constructor(private readonly projects: ProjectSettings) {}

  async getCollection(projectId: string): Promise<string | undefined> {
    const raw = await this.projects.get(projectId, ["zoteroCollection"]);
    return typeof raw === "string" && raw ? raw : undefined;
  }

  setCollection(projectId: string, collectionKey: string | null): Promise<void> {
    return this.projects.set(projectId, ["zoteroCollection"], collectionKey || undefined);
  }
}

/**
 * The user settings. Non-secret fields live in the settings file; the
 * credentials go through `secrets`, as `PostgrestSettingsRepository` does.
 */
export class FileSettingsRepository implements ISettingsRepository, SettingsWrites {
  constructor(
    private readonly settings: SettingsSection,
    private readonly secrets: SecretsStore,
  ) {}

  async get(): Promise<UserSettings> {
    // A failed read throws: shown as "no keys", the next save would wipe them.
    const secrets = await this.secrets.load();
    await this.settings.loaded?.();
    const s = this.settings;
    const ai = isObject(s.get(["aiAccess"])) ? typedCore().normalizeAiAccessSettings(s.get(["aiAccess"]) as never) : undefined;
    const search = s.get(["search"]);
    const hydrated = typedCore().hydrateUserSettings({
      zoteroApiKey: secrets.zoteroApiKey ?? undefined,
      zoteroLibrary: this.text(["zoteroLibrary"]),
      semanticScholarKey: secrets.semanticScholarKey ?? undefined,
      integrations: mergeIntegrations(this.plainIntegrations(), secrets.integrations ?? undefined),
      ...this.disclaimer(),
      appearance: this.appearance(),
      aiAccess: ai
        ? {
            enabled: ai.enabled,
            disclosureAcceptedAt: ai.disclosureAcceptedAt ?? undefined,
            readCategories: ai.readCategories,
            proposalKinds: ai.proposalKinds,
            autoIncludeNewSourceCategories: ai.autoIncludeNewSourceCategories ?? undefined,
          }
        : undefined,
    }) as UserSettings;
    return isObject(search) ? { ...hydrated, search: clone(search) as UserSettings["search"] } : hydrated;
  }

  /**
   * Writes the secrets when a secret field differs from the store. `undefined` keeps the stored value;
   * an empty string clears it. A save with no change never reaches the store, so a browser build with
   * no keychain does not refuse an unrelated settings save.
   */
  private async saveSecrets(settings: UserSettings, secret: Integrations): Promise<void> {
    const current: Secrets = await this.secrets.load();
    const merged = applyFields(current.integrations, secret);
    const next: Secrets = {
      zoteroApiKey: settings.zoteroApiKey !== undefined ? settings.zoteroApiKey || undefined : current.zoteroApiKey,
      semanticScholarKey:
        settings.semanticScholarKey !== undefined ? settings.semanticScholarKey || undefined : current.semanticScholarKey,
      integrations: settings.integrations === undefined ? current.integrations : Object.keys(merged).length > 0 ? merged : undefined,
    };
    const changed =
      next.zoteroApiKey !== current.zoteroApiKey ||
      next.semanticScholarKey !== current.semanticScholarKey ||
      JSON.stringify(next.integrations ?? null) !== JSON.stringify(current.integrations ?? null);
    if (changed) await this.secrets.save(next);
  }
  async getMetadata(): Promise<SettingsMetadata> {
    await this.settings.loaded?.();
    const out: SettingsMetadata = { ...this.disclaimer() };
    const appearance = this.appearance();
    if (appearance) out.appearance = appearance;
    return out;
  }

  /**
   * Merges the given integration fields into the stored ones: a field set to "" is removed (disconnect),
   * a field left undefined keeps its stored value, and other providers are kept. Disclaimer, appearance,
   * AI access and search are replaced when given; an unset disclaimer, appearance or AI access keeps the stored one.
   */
  async save(settings: UserSettings): Promise<void> {
    const { secret, plain } = splitIntegrations(settings.integrations ?? {});
    const plainNext = applyFields(this.plainIntegrations(), plain);
    const plainValue = Object.keys(plainNext).length > 0 ? plainNext : undefined;
    // Every planned write is checked before the first one, so a refusal cannot leave a partial save.
    if (settings.integrations) assertNoSecret(["integrationSettings"], plainValue);
    await this.saveSecrets(settings, secret);
    const s = this.settings;
    // Awaited: each set resolves only once its write has reached settings.json.
    if (settings.integrations) await s.set(["integrationSettings"], plainValue);
    await s.set(["zoteroLibrary"], settings.zoteroLibrary || undefined);
    if (settings.disclaimerAcceptedAt !== undefined || settings.disclaimerVersion !== undefined) {
      await s.set(["disclaimer"], { acceptedAt: settings.disclaimerAcceptedAt, version: settings.disclaimerVersion });
    }
    if (settings.appearance) await s.set(["appearance"], clone(settings.appearance));
    if (settings.aiAccess) await s.set(["aiAccess"], clone(settings.aiAccess));
    if (settings.search) await s.set(["search"], clone(settings.search));
  }

  saveDisclaimer(acceptedAt: string, version: number): Promise<void> {
    return Promise.resolve(this.settings.set(["disclaimer"], { acceptedAt, version }));
  }

  acceptDisclaimer(): Promise<void> {
    return this.saveDisclaimer(new Date().toISOString(), CURRENT_DISCLAIMER_VERSION);
  }

  /** Merges over the stored appearance, then normalizes. */
  saveAppearance(appearance: UserAppearance): Promise<void> {
    const stored = this.settings.get(["appearance"]);
    const merged = { ...(isObject(stored) ? stored : {}), ...appearance };
    return Promise.resolve(this.settings.set(["appearance"], typedCore().normalizeAppearance(merged) ?? undefined));
  }

  saveNoticeSeen(version: string): Promise<void> {
    if (!version) return Promise.reject(new Error("A release notice version is required."));
    return Promise.resolve(this.settings.set(["releaseNoticeSeen"], version));
  }

  /** The release notice last dismissed, if any. */
  noticeSeen(): string | undefined {
    return this.text(["releaseNoticeSeen"]);
  }

  private plainIntegrations(): Integrations | undefined {
    const raw = this.settings.get(["integrationSettings"]);
    return isObject(raw) ? (clone(raw) as Integrations) : undefined;
  }

  private text(key: readonly string[]): string | undefined {
    const v = this.settings.get(key);
    return typeof v === "string" && v ? v : undefined;
  }

  private disclaimer(): Pick<UserSettings, "disclaimerAcceptedAt" | "disclaimerVersion"> {
    const d = this.settings.get(["disclaimer"]);
    if (!isObject(d)) return {};
    const out: Pick<UserSettings, "disclaimerAcceptedAt" | "disclaimerVersion"> = {};
    if (typeof d.acceptedAt === "string") out.disclaimerAcceptedAt = d.acceptedAt;
    if (typeof d.version === "number") out.disclaimerVersion = d.version;
    return out;
  }

  private appearance(): UserAppearance | undefined {
    const raw = this.settings.get(["appearance"]);
    return isObject(raw) ? ((typedCore().normalizeAppearance(raw) ?? undefined) as UserAppearance | undefined) : undefined;
  }
}

/** The secrets key of one project's sync integration (kept apart from plugin credentials). */
function integrationSecretKey(projectId: string, provider: SyncProvider): string {
  return `sync:${projectId}:${provider}`;
}

/** Small per-project UI choices (0.9.15) in the project's settings file; null drops one. */
export class FileProjectPrefs implements ProjectPrefs {
  constructor(private readonly projects: ProjectSettings) {}

  get(projectId: string, name: ProjectPrefName): Promise<unknown> {
    return this.projects.get(projectId, [name]);
  }

  set(projectId: string, name: ProjectPrefName, value: unknown): Promise<void> {
    return this.projects.set(projectId, [name], value === null || value === undefined ? undefined : clone(value));
  }
}

/**
 * Sync integrations per project (0.9.7): the non-secret fields live in the project's
 * settings file under `sync.<provider>` (0.9.15); the token goes through the
 * `SecretsStore` (workspace level, keyed by project), never into a file or the database.
 */
export class FileIntegrationsStore implements IIntegrationsStore {
  constructor(
    private readonly projects: ProjectSettings,
    private readonly secrets: SecretsStore,
  ) {}

  // Saves run one at a time: each reads the secrets map, so overlapping saves
  // would each write back a copy that drops the other's token.
  private queue: Promise<void> = Promise.resolve();

  async get(projectId: string, provider: SyncProvider): Promise<Integration> {
    const meta = await this.projects.get(projectId, ["sync", provider]);
    const stored: Partial<Integration> = isObject(meta) ? meta : {};
    const token = (await this.secrets.load()).integrations?.[integrationSecretKey(projectId, provider)]?.token;
    return {
      enabled: false,
      branch: DEFAULT_GIT_BRANCH,
      ...stored,
      provider,
      ...(token === undefined ? {} : { token }),
    };
  }

  save(projectId: string, integration: Integration): Promise<void> {
    const run = this.queue.then(() => this.write(projectId, integration));
    this.queue = run.catch(() => undefined);
    return run;
  }

  // Secrets first: if the secrets write fails, the meta is not changed either.
  private async write(projectId: string, integration: Integration): Promise<void> {
    const { token, ...meta } = integration;
    const current = await this.secrets.load();
    const key = integrationSecretKey(projectId, integration.provider);
    const integrations = { ...current.integrations };
    if (token) integrations[key] = { token };
    else delete integrations[key];
    await this.secrets.save({ ...current, integrations });
    await this.projects.set(projectId, ["sync", integration.provider], meta);
  }

  /**
   * Moves a renamed project's sync tokens to its new name, or drops them when `to` is null (a deleted
   * project), so a new project of the old name never signs in with them.
   */
  moveProject(from: string, to: string | null): Promise<void> {
    const run = this.queue.then(async () => {
      const current = await this.secrets.load();
      const prefix = integrationSecretKey(from, "" as SyncProvider);
      const integrations = { ...current.integrations };
      const moving = Object.keys(integrations).filter((key) => key.startsWith(prefix));
      if (moving.length === 0) return;
      for (const key of moving) {
        const fields = integrations[key];
        delete integrations[key];
        if (to !== null && fields) integrations[integrationSecretKey(to, key.slice(prefix.length) as SyncProvider)] = fields;
      }
      await this.secrets.save({ ...current, integrations });
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
