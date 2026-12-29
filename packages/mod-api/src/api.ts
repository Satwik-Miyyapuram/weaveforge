import type { AiToolName } from "@weaveforge/core";
import type { ModPermission } from "./manifest.js";

/** Removes whatever a register call added. */
export type Disposer = () => void;

/** Fills `el`; the function it returns, if any, cleans up when `el` goes away. */
export type Mount<Ctx = void> = (el: HTMLElement, ctx: Ctx) => void | (() => void);

export interface ModCommand {
  id: string;
  label: string;
  /** Keys that run it from anywhere, e.g. "Mod+Shift+K" (Mod = Ctrl, or Cmd on a Mac). */
  shortcut?: string;
  run: () => void;
}

export interface ModMenuItem {
  id: string;
  label: string;
  onSelect?: () => void;
}

export interface ModContextMenu {
  id: string;
  /** CSS selector of what the right-click must land on, e.g. ".note-row". */
  selector: string;
  items: (target: Element) => readonly ModMenuItem[];
}

export interface ModToolbarButton {
  id: string;
  /** Target toolbar: "ink", "reader", "editor", "canvas", "papers", "notes", "experiments", "plan", "logbook", "report". */
  toolbar: string;
  label: string;
  /** One or two characters on the button; the label is its tooltip. */
  icon?: string;
  run: () => void;
}

export interface ModHomeCard {
  id: string;
  label: string;
  mount: Mount;
}

export type ModSidePanelLocation =
  | "reader"
  | "notes"
  | "papers"
  | "experiments"
  | "plan"
  | "logbook"
  | "report"
  | "graph";

export interface ModSidePanel {
  id: string;
  where: ModSidePanelLocation;
  label: string;
  mount: Mount;
}

export type ModDetailScreen = "paper" | "note" | "experiment" | "milestone" | "report-section";

export interface ModDetailContext {
  id: string;
  entity?: unknown;
}

export interface ModDetailSection {
  id: string;
  screen: ModDetailScreen;
  label: string;
  mount: Mount<ModDetailContext>;
}

export interface ModPaletteHit {
  id: string;
  label: string;
  meta?: string;
  run: () => void;
}

export interface ModPaletteProvider {
  id: string;
  search(query: string): ModPaletteHit[] | Promise<ModPaletteHit[]>;
}

export interface ModStatusBarItem {
  id: string;
  align?: "left" | "right";
  mount: Mount;
}

export interface ModToastAction {
  label: string;
  run: () => void;
}

export interface ModModalOptions {
  title: string;
  mount: Mount<{ close: () => void }>;
}

/** A page at `/mods?id=<mod id>:<page id>`. */
export interface ModPage {
  id: string;
  label: string;
  mount: Mount;
}

/** What a file view gets: the file, and a way to write it back. */
export interface ModFileViewContext {
  path: string;
  text: string;
  save(text: string): Promise<void>;
}

/** Opens files of one extension in a pane, e.g. `.kanban`. */
export interface ModFileView {
  extension: string;
  label: string;
  mount: Mount<ModFileViewContext>;
}

/** Turns a picked file into a new note. */
export interface ModImporter {
  id: string;
  label: string;
  extensions: readonly string[];
  import(file: { name: string; text: string }): Promise<{ title: string; body: string }>;
}

/** Turns a note into a file to save, from the note's right-click menu. */
export interface ModExporter {
  id: string;
  label: string;
  extension: string;
  export(note: { title: string; body: string }): string | Promise<string>;
}

/** Draws fenced code blocks of one language (```language) in rendered markdown. */
export interface ModCodeBlock {
  language: string;
  render(el: HTMLElement, source: string): void | (() => void);
}

/** A custom Light or Dark theme contributed by a mod. */
export interface ModThemeRegistration {
  id: string;
  label: string;
  config: Record<string, unknown>;
}

/** Workspace lifecycle events a mod can subscribe to. */
export type ModEventName =
  | "paper:created"
  | "paper:updated"
  | "paper:deleted"
  | "note:created"
  | "note:saved"
  | "note:deleted"
  | "canvas:saved"
  | "experiment:created"
  | "experiment:updated"
  | "experiment:deleted"
  | "plan:updated"
  | "logbook:created"
  | "logbook:updated"
  | "report:updated"
  | "project:switched"
  | "route:changed"
  | "file:opened"
  | "file:modified"
  | "theme:changed";

export interface ModWorkspaceEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export interface ModWorkspaceStat {
  path: string;
  isDir: boolean;
  size?: number;
  mtimeMs?: number;
}

/** Direct domain APIs available to mods with `workspace:read` / `workspace:write` permissions. */
export interface ModPapersApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  add(input: Record<string, unknown>): Promise<unknown>;
  importRef(ref: { kind: "url" | "arxiv" | "doi" | "zotero"; value: string }, status?: string): Promise<unknown>;
  update(id: string, patch: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<void>;
  hasPdf(id: string): Promise<boolean>;
  attachPdf(id: string, bytes: ArrayBuffer | Uint8Array): Promise<void>;
  getAnnotations(paperId: string): Promise<unknown[]>;
  addAnnotation(input: Record<string, unknown>): Promise<unknown>;
}

export interface ModNotesApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  create(input: Record<string, unknown>): Promise<unknown>;
  update(id: string, patch: Record<string, unknown>): Promise<unknown>;
  rename(id: string, title: string): Promise<unknown>;
  remove(id: string): Promise<void>;
}

export interface ModCanvasesApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  create(title: string, canvasJson?: string): Promise<unknown>;
  update(id: string, canvasJson: string): Promise<unknown>;
  remove(id: string): Promise<void>;
}

export interface ModReadingListsApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  create(input: Record<string, unknown>): Promise<unknown>;
  update(id: string, patch: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<void>;
  listItems(listId: string): Promise<unknown[]>;
  addItem(listId: string, item: { paperId?: string; vaultPageId?: string }): Promise<unknown>;
  removeItem(listId: string, item: { paperId?: string; vaultPageId?: string }): Promise<void>;
}

export interface ModRelationsApi {
  list(): Promise<unknown[]>;
  add(input: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<void>;
}

export interface ModExperimentsApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  create(input: Record<string, unknown>): Promise<unknown>;
  update(id: string, patch: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<void>;
  getMetrics(experimentId: string): Promise<unknown[]>;
}

export interface ModPlanApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  create(input: Record<string, unknown>): Promise<unknown>;
  update(id: string, patch: Record<string, unknown>): Promise<unknown>;
  setStatus(id: string, status: string): Promise<unknown>;
  remove(id: string): Promise<void>;
}

export interface ModLogbookApi {
  list(): Promise<unknown[]>;
  get(id: string): Promise<unknown | null>;
  create(input: Record<string, unknown>): Promise<unknown>;
  update(id: string, patch: Record<string, unknown>): Promise<unknown>;
  remove(id: string): Promise<void>;
}

export interface ModReportApi {
  listSections(): Promise<unknown[]>;
  getSection(id: string): Promise<unknown | null>;
  createSection(input: Record<string, unknown>): Promise<unknown>;
  updateSection(id: string, patch: Record<string, unknown>): Promise<unknown>;
  removeSection(id: string): Promise<void>;
}

export interface ModTagsApi {
  list(): Promise<unknown[]>;
  add(entityKind: "paper" | "note", id: string, tag: string): Promise<void>;
  remove(entityKind: "paper" | "note", id: string, tag: string): Promise<void>;
}

export interface ModProjectsApi {
  current(): Promise<unknown | null>;
  list(): Promise<unknown[]>;
  create(name: string): Promise<unknown>;
  switch(projectId: string): Promise<void>;
}

export interface ModSearchApi {
  query(text: string, opts?: { limit?: number; kinds?: readonly string[] }): Promise<unknown[]>;
}

export interface ModWorkspaceFsApi {
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  readBytes(path: string): Promise<Uint8Array | null>;
  writeBytes(path: string, bytes: Uint8Array | ArrayBuffer): Promise<void>;
  list(dir?: string): Promise<ModWorkspaceEntry[]>;
  stat(path: string): Promise<ModWorkspaceStat | null>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}

/**
 * What a mod gets in `onload`. Direct domain APIs are gated by `workspace:read` /
 * `workspace:write`, theme registration by `ui:theme`, network fetches by `network:<host>`,
 * and AI/MCP tools by `api.tools`.
 *
 * Every register call returns a disposer; whatever is still registered when
 * the mod stops is removed for it.
 */
export interface ModApi {
  /** The mod's id, from its manifest. */
  id: string;
  /** Calls an MCP tool by name; rejects when the mod lacks its permission. */
  tools: {
    call(name: AiToolName, input: Record<string, unknown>): Promise<unknown>;
  };
  /** Direct domain APIs across every WeaveForge feature. */
  papers: ModPapersApi;
  notes: ModNotesApi;
  canvases: ModCanvasesApi;
  readingLists: ModReadingListsApi;
  relations: ModRelationsApi;
  experiments: ModExperimentsApi;
  plan: ModPlanApi;
  logbook: ModLogbookApi;
  report: ModReportApi;
  tags: ModTagsApi;
  projects: ModProjectsApi;
  search: ModSearchApi;
  workspace: ModWorkspaceFsApi;
  /** UI & chrome extensibility across all screens. */
  ui: {
    registerCommand(command: ModCommand): Disposer;
    registerContextMenu(menu: ModContextMenu): Disposer;
    registerToolbarButton(button: ModToolbarButton): Disposer;
    registerHomeCard(card: ModHomeCard): Disposer;
    registerSidePanel(panel: ModSidePanel): Disposer;
    registerPage(page: ModPage): Disposer;
    registerDetailSection(section: ModDetailSection): Disposer;
    registerPaletteProvider(provider: ModPaletteProvider): Disposer;
    registerStatusBarItem(item: ModStatusBarItem): Disposer;
    navigate(path: string): void;
    toast(message: string, action?: ModToastAction): void;
    openModal(options: ModModalOptions): Disposer;
  };
  /** Register custom Light/Dark themes (`ui:theme`). */
  themes: {
    register(theme: ModThemeRegistration): Disposer;
  };
  /** Subscribe to workspace lifecycle events. */
  events: {
    on(event: ModEventName, handler: (payload: unknown) => void): Disposer;
  };
  /** Permission-checked HTTP fetch (`network:<host>`). */
  network: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };
  files: {
    registerView(view: ModFileView): Disposer;
    registerImporter(importer: ModImporter): Disposer;
    registerExporter(exporter: ModExporter): Disposer;
  };
  markdown: {
    registerCodeBlock(block: ModCodeBlock): Disposer;
  };
  /** The mod's own settings, namespaced under its id in the workspace settings file. */
  settings: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
}

/** The permission a tool call needs: suggestions write, everything else reads. */
export function toolPermission(name: AiToolName): ModPermission {
  return name.startsWith("suggest_") ? "files:write" : "files:read";
}
