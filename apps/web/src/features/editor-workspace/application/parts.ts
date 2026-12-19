import { getContainer } from "@/bootstrap";
import { overleafSidebarRows } from "@/features/report/index";
import { activeProjectRoot } from "@/features/workspace/application/parts";
import { logToApp } from "@/lib/error-report/app-log";
import { type CiteCompletion } from "@/lib/hooks/use-cite-links";
import { readyCore } from "@/lib/rust-core";
import type { PaneLayout, SectionState, WorkspaceTreeNode } from "@weaveforge/wasm";

// --- explorer-state ---
/**
 * Which explorer rows are expanded, kept per device in `localStorage` (not synced). The store is a
 * parameter so the rules test without a DOM.
 */
export type { SectionState };

export const EXPLORER_STORAGE_KEY = "weaveforge.explorer.expanded";
/**
 * Set once the record has been corrected for the roots the tree has.
 *
 * Its own key, and not a shape inside the record: see `readMigrated`.
 */
const MIGRATED_KEY = "weaveforge.explorer.roots-migrated";
const HIDDEN_KEY = "weaveforge.explorer.hidden";

/** Whether the panel is put away. Off the first time, like VS Code's side bar. */
export function readHidden(store: Storage | undefined): boolean {
  try {
    return store?.getItem(HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeHidden(store: Storage | undefined, hidden: boolean): void {
  try {
    if (hidden) store?.setItem(HIDDEN_KEY, "1");
    else store?.removeItem(HIDDEN_KEY);
  } catch {
    // Storage is a convenience; the panel works without it.
  }
}

const WIDTH_KEY = "weaveforge.explorer.width";
/** The `--workspace-explorer` default in editor-workspace.css. */
export const EXPLORER_WIDTH_DEFAULT = 260;
export const EXPLORER_WIDTH_MIN = 180;
export const EXPLORER_WIDTH_MAX = 600;

/** A whole-pixel width inside the bounds; not a number means the default. */
export function clampExplorerWidth(width: number): number {
  if (!Number.isFinite(width)) return EXPLORER_WIDTH_DEFAULT;
  return Math.min(EXPLORER_WIDTH_MAX, Math.max(EXPLORER_WIDTH_MIN, Math.round(width)));
}

/** The panel's dragged width on this device, like `readHidden`. */
export function readExplorerWidth(store: Storage | undefined): number {
  try {
    const saved = store?.getItem(WIDTH_KEY);
    return saved ? clampExplorerWidth(Number(saved)) : EXPLORER_WIDTH_DEFAULT;
  } catch {
    return EXPLORER_WIDTH_DEFAULT;
  }
}

export function writeExplorerWidth(store: Storage | undefined, width: number): void {
  try {
    store?.setItem(WIDTH_KEY, String(width));
  } catch {
    // Storage is a convenience; the panel works without it.
  }
}
export const SECTIONS_STORAGE_KEY = "weaveforge.explorer.sections";

export interface KeyValueStore {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/**
 * The rows to open, from storage when there is a record and from the tree when there is not. `migrate`
 * marks the one read per session that may correct a record written before a root existed.
 */
export function readExpanded(
  store: KeyValueStore | undefined,
  roots: readonly string[],
  migrate = false,
): Set<string> {
  const fallback = readyCore().defaultExpanded(roots);
  if (!store) return new Set(fallback);
  try {
    // Parsing is Rust's (`parse_explorer_keys`): absent or unusable is null, and
    // an empty list is a real answer, honoured rather than treated as missing.
    const keys = readyCore().parseExplorerKeys(store.getItem(EXPLORER_STORAGE_KEY));
    if (keys === null) return new Set(fallback);
    const saved = new Set(keys);
    // An empty record is a decision — "I collapsed everything" — and is never
    // migrated *from*: filling it in would undo the one answer that is a choice
    // rather than a record of a shape.
    if (saved.size === 0) return saved;
    // Once per browser, not per session: a fresh session cannot tell "record predates the root" from
    // "the reader collapsed it"; the stored flag does.
    return migrate && !readMigrated(store) ? readyCore().migratedExpanded(saved, roots) : saved;
  } catch {
    return new Set(fallback);
  }
}

/**
 * Whether this browser has already been corrected for the roots it lacked.
 *
 * A separate key rather than a shape inside the record, because the record's
 * shape is exactly what is ambiguous: an absent root may be a collapse.
 */
export function readMigrated(store: KeyValueStore | undefined): boolean {
  try {
    return store?.getItem(MIGRATED_KEY) === "1";
  } catch {
    return true;
  }
}

export function writeMigrated(store: KeyValueStore | undefined): void {
  try {
    store?.setItem(MIGRATED_KEY, "1");
  } catch {
    // Storage disabled: the correction then happens once per session, which is
    // the old behaviour and still better than nothing.
  }
}

export function writeExpanded(store: KeyValueStore | undefined, expanded: Iterable<string>): void {
  try {
    store?.setItem(EXPLORER_STORAGE_KEY, JSON.stringify([...expanded]));
  } catch {
    // Storage disabled. The tree still expands for this session.
  }
}

/**
 * The sections the explorer stacks, each collapsible. A section is a view over documents, not where they
 * live, so the same paper can appear in two sections.
 */
export interface ExplorerSection {
  id: string;
  title: string;
  /** Top-level rows. Each carries its own children. */
  tree: readonly WorkspaceTreeNode[];
  /** Sections that start collapsed, like VS Code's Outline. */
  collapsedByDefault?: boolean;
}

/** Which sections are open, honouring each section's own default. */
export function readSections(
  store: KeyValueStore | undefined,
  sections: readonly ExplorerSection[],
): SectionState {
  const defaults = (): SectionState => ({ open: new Set(readyCore().defaultOpenSections(sections)) });
  try {
    const ids = readyCore().parseExplorerKeys(store?.getItem(SECTIONS_STORAGE_KEY) ?? null);
    if (ids === null) return defaults();
    return { open: new Set(ids) };
  } catch {
    return defaults();
  }
}

export function writeSections(store: KeyValueStore | undefined, state: SectionState): void {
  try {
    store?.setItem(SECTIONS_STORAGE_KEY, JSON.stringify([...state.open]));
  } catch {
    // Storage disabled. The sections still collapse for this session.
  }
}

// --- keybindings ---
export {
  commandForChord,
  isTypingTarget,
  type KeyChord,
  type TabNumberCommand,
  type WorkspaceCommand,
} from "./workspace-chords";

// --- layout-storage ---
/**
 * The pane layout, across restarts, per device. Validated on read (Rust `layoutFromRecord`): anything
 * that does not parse becomes one empty pane rather than a blank workspace.
 */
export const LAYOUT_STORAGE_KEY = "weaveforge.editor.layout";

/** Storage that can also forget a key; `localStorage` is one. */
type LayoutStore = KeyValueStore & { removeItem?: (key: string) => void };

/**
 * The raw record for a project (`readyCore().layoutStorageKey`). Layouts under the old plain key are
 * adopted by the first project opened and the plain key cleared.
 */
function readRaw(store: LayoutStore, projectId: string | null | undefined): string | null {
  const key = readyCore().layoutStorageKey(projectId ?? undefined);
  const own = store.getItem(key);
  if (own || key === LAYOUT_STORAGE_KEY) return own;
  const legacy = store.getItem(LAYOUT_STORAGE_KEY);
  if (!legacy) return null;
  store.setItem(key, legacy);
  store.removeItem?.(LAYOUT_STORAGE_KEY);
  return legacy;
}

export function readLayout(
  store: LayoutStore | undefined,
  projectId?: string | null,
): PaneLayout {
  if (!store) return readyCore().emptyLayout();
  try {
    return readyCore().layoutFromRecord(readRaw(store, projectId));
  } catch {
    return readyCore().emptyLayout();
  }
}

export function writeLayout(
  store: KeyValueStore | undefined,
  layout: PaneLayout,
  projectId?: string | null,
): void {
  try {
    store?.setItem(readyCore().layoutStorageKey(projectId ?? undefined), JSON.stringify(layout));
  } catch {
    // Storage disabled. The layout still holds for this session.
  }
}

/**
 * Layout tabs naming a paper by its old id take the paper's path (`legacy`: old id to path).
 * Returned as is when nothing matches.
 */
export function remapPaperTabs(layout: PaneLayout, legacy: ReadonlyMap<string, string>): PaneLayout {
  if (legacy.size === 0) return layout;
  const core = readyCore();
  // Keyed by the core's tab key, so a remap matches only a paper tab, never a tab of another kind.
  const byKey = new Map([...legacy].map(([id, path]) => [core.tabKey({ kind: "paper", id }), path]));
  return remapTabs(layout, (tab) => byKey.get(core.tabKey(tab)));
}

/**
 * The same for the other items (the 0.9.9 item id strip): a tab that names an old item id
 * (`legacy`: old id to path) takes the item's path. Ids are uuids, so no other tab names one.
 */
export function remapItemTabs(layout: PaneLayout, legacy: ReadonlyMap<string, string>): PaneLayout {
  if (legacy.size === 0) return layout;
  return remapTabs(layout, (tab) => legacy.get(tab.id));
}

/** `layout` with each tab `pathOf` names a path for taking that path as its id; as is when none does. */
function remapTabs(layout: PaneLayout, pathOf: (tab: { kind: string; id: string }) => string | undefined): PaneLayout {
  let changed = false;
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== "object") return node;
    const record = node as Record<string, unknown>;
    if (record.type === "leaf" && Array.isArray(record.tabs)) {
      const tabs = record.tabs.map((tab: { kind: string; id: string }) => {
        const path = pathOf(tab);
        if (path === undefined) return tab;
        changed = true;
        return { ...tab, id: path };
      });
      return { ...record, tabs };
    }
    if (Array.isArray(record.children)) return { ...record, children: record.children.map(walk) };
    return node;
  };
  const root = walk(layout.root) as PaneLayout["root"];
  return changed ? { ...layout, root } : layout;
}

// --- workspace-load ---
/**
 * The workspace's documents in one load: notes, papers and report sections as `Document`s, completion
 * rows, the explorer tree and reading lists.
 */
// --- section-fallback ---
/**
 * One explorer section's load, isolated: a failing section falls back without taking the others down,
 * and the failure is logged.
 */
export function sectionOr<T, F>(load: Promise<T>, section: string, fallback: F): Promise<T | F> {
  return load.catch((err: unknown) => {
    logToApp({
      level: "warn",
      source: "workspace",
      message: `The ${section} section could not load`,
      detail: err instanceof Error ? err.message : String(err),
    });
    return fallback;
  });
}

// --- workspace-load ---
export interface Document {
  kind: string;
  id: string;
  title: string;
  body: string;
  /**
   * Whether `body` is the whole document. A `vault.flat` summary holds only a 320-char preview; saving from
   * it would truncate the note, so a tab hydrates before mounting an editor.
   */
  hydrated: boolean;
  /** Where the document sits, for the breadcrumbs. */
  path: string;
  /** A note's folder; the tree nests notes by parent. */
  parentId?: string;
  /** A paper's keyword tags, for `#tag` completion. Notes carry theirs inline. */
  tags?: readonly string[];
}

/** What a reload puts into the screen's state. */
export interface WorkspaceData {
  documents: Document[];
  completions: CiteCompletion[];
  tree: WorkspaceTreeNode[];
  listsTree: WorkspaceTreeNode[];
  membership: ReadonlyMap<string, string[]>;
  /**
   * Set when the Overleaf rows were still on their way: the same assembly with
   * them in. The Overleaf list is a network call, and the workspace does not
   * wait on it to show the documents it already has.
   */
  withOverleaf?: () => Promise<WorkspaceData>;
}

export { EditorBases, NoteSaves } from "@/lib/editor-bases";

/** The promise's value if it has already settled, else `undefined`, without waiting. */
export async function ifSettled<T>(load: Promise<T>): Promise<T | undefined> {
  const notYet = Symbol("not yet");
  const first = await Promise.race([load, Promise.resolve(notYet)]);
  return first === notYet ? undefined : (first as T);
}

/**
 * Load the workspace. `hydrated` is the full note bodies fetched so far, by id, kept while the summary
 * still describes them. Assembly is one Rust pass (`assembleWorkspace`).
 */
export async function loadWorkspace(hydrated: ReadonlyMap<string, string>): Promise<WorkspaceData> {
  // One lookup for the whole load: the tree, the log rows and every other path
  // here describe the same project's folder.
  const projectRoot = await activeProjectRoot();
  const container = getContainer();
  // Overleaf is asked for alongside the reads but not waited on with them.
  const overleafRows = sectionOr(overleafSidebarRows(), "overleaf", []);
  const [vault, papers, report, lists, log] = await Promise.all([
    container.vault.loadScreenData(),
    sectionOr(container.papers.loadScreenData(), "papers", null),
    sectionOr(container.report.loadScreenData(), "report", null),
    sectionOr(container.readingLists.loadScreenData(), "reading lists", null),
    // A log entry is markdown and is edited like one, so it is loaded like the
    // other text kinds. Its own screen's read, reused rather than a second query
    // — and caught, because a logbook that will not load must not take Notes,
    // Papers and the Report down with it.
    sectionOr(container.logbook.loadEntries(), "log", null),
  ]);

  const listRows = lists?.lists ?? [];
  // Reading-list items are the one fetch the assembly needs and does not make.
  // They are asked for only when the lists loaded and there is a list to ask about.
  const listItems =
    lists && listRows.length > 0
      ? await sectionOr(
          container.readingLists.listItemsForLists(listRows.map((list) => list.id)),
          "list items",
          [],
        )
      : [];

  // `hydrated` is read when each assembly runs, so the later one keeps the
  // bodies fetched in between.
  const assemble = (overleaf: Awaited<typeof overleafRows>): WorkspaceData =>
    readyCore().assembleWorkspace({
      projectRoot,
      vault: vault.flat,
      papers: papers?.papers ?? [],
      reportSections: report?.flat ?? [],
      listsLoaded: Boolean(lists),
      lists: listRows,
      listItems,
      logs: log ?? [],
      overleaf,
      hydrated: [...hydrated].map(([id, body]) => ({ id, body })),
    });
  const overleaf = await ifSettled(overleafRows);
  if (overleaf !== undefined) return assemble(overleaf);
  return { ...assemble([]), withOverleaf: async () => assemble(await overleafRows) };
}
