import { legacyPaperIds } from "@/features/papers";
import type { PaneLayout } from "@weaveforge/wasm";
import type { Document, WorkspaceData } from "../application/parts";
import { legacyItemIds } from "@/backend/providers/files/legacy-item-ids";
import { remapItemTabs, remapPaperTabs } from "../application/parts";

/** Restored tabs that name a paper or another item by its old id now name its path. */
export function remapToLegacyPaperIds(saved: PaneLayout): PaneLayout {
  return remapItemTabs(remapPaperTabs(saved, legacyPaperIds()), legacyItemIds());
}

/** `byKey` without the entries of documents no longer open; `byKey` itself when nothing closed. */
export function keepOpen<T>(byKey: Record<string, T>, open: ReadonlySet<string>): Record<string, T> {
  const keys = Object.keys(byKey);
  if (keys.every((key) => open.has(key))) return byKey;
  return Object.fromEntries(keys.filter((key) => open.has(key)).map((key) => [key, byKey[key]!]));
}

/**
 * `next` with each lazy document that was open in full before the reload, but came back as a summary,
 * kept at its open body, plus the list to fetch again. A listing read before a save landed has a preview
 * the saved body no longer starts with; showing the loader then would remount the open editor and drop
 * its undo history. The fetch brings in whatever the file holds now.
 */
export function keepHydratedBodies(
  previous: readonly Document[] | null,
  next: Document[],
  lazy: (kind: string) => boolean,
): { documents: Document[]; refetch: { kind: string; id: string }[] } {
  const refetch: { kind: string; id: string }[] = [];
  if (!previous) return { documents: next, refetch };
  const open = new Map(previous.filter((d) => d.hydrated).map((d) => [`${d.kind}:${d.id}`, d]));
  const documents = next.map((doc) => {
    const kept = !doc.hydrated && lazy(doc.kind) ? open.get(`${doc.kind}:${doc.id}`) : undefined;
    if (!kept) return doc;
    refetch.push({ kind: doc.kind, id: doc.id });
    return { ...doc, body: kept.body, hydrated: true };
  });
  return { documents, refetch };
}

export function store(): Storage | undefined {
  return typeof localStorage === "undefined" ? undefined : localStorage;
}

/**
 * Whether closing the window now could lose an edit: a save (text or ink)
 * running or failed, or ink or typing still waiting on its debounce.
 */
export function closeWouldLoseWork(state: {
  pending: number;
  dirty: boolean;
  inkPending: number;
  inkFailed: boolean;
  bodyPending: boolean;
}): boolean {
  return state.pending > 0 || state.dirty || state.inkPending > 0 || state.inkFailed || state.bodyPending;
}

/** How many closed tabs `⌘⇧T` can bring back. */
export const CLOSED_TABS_KEPT = 20;

/**
 * Serialize open note IDs into a stable React effect dependency key without
 * splitting on spaces (note IDs/paths may contain spaces or any other character).
 */
export function encodeOpenNoteIds(ids: readonly string[]): string {
  return JSON.stringify(ids);
}

/** Inverse of `encodeOpenNoteIds`. */
export function decodeOpenNoteIds(key: string): string[] {
  if (!key) return [];
  const parsed: unknown = JSON.parse(key);
  return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
}

const SNAPSHOT_KEY = "wf.workspace.snapshot";
/** A snapshot keeps a lazy note's preview only: the full body is read when the note opens. */
const SNAPSHOT_PREVIEW = 320;

/**
 * Keep the last load's documents and trees, so the next open shows them at once
 * and refreshes from the files after. A cache only: the files stay the truth.
 * A storage too full for it just goes without.
 */
export function writeSnapshot(
  storage: Storage | undefined,
  projectId: string | null,
  data: WorkspaceData,
  lazy: (kind: Document["kind"]) => boolean,
): void {
  if (!storage) return;
  const key = `${SNAPSHOT_KEY}:${projectId ?? ""}`;
  const documents = data.documents.map((doc) =>
    lazy(doc.kind) ? { ...doc, body: doc.body.slice(0, SNAPSHOT_PREVIEW), hydrated: false } : doc,
  );
  const { completions, tree, listsTree } = data;
  try {
    storage.setItem(key, JSON.stringify({ documents, completions, tree, listsTree, membership: [...data.membership] }));
  } catch {
    try { storage.removeItem(key); } catch { /* storage gone */ }
  }
}

/** Forget a deleted project's snapshot, so a project made again under its name never opens on it. */
export function dropSnapshot(storage: Storage | undefined, projectId: string): void {
  try { storage?.removeItem(`${SNAPSHOT_KEY}:${projectId}`); } catch { /* storage gone */ }
}

/** The last snapshot of this project, or `null` when there is none or it will not parse. */
export function readSnapshot(storage: Storage | undefined, projectId: string | null): WorkspaceData | null {
  try {
    const raw = storage?.getItem(`${SNAPSHOT_KEY}:${projectId ?? ""}`);
    if (!raw) return null;
    const snap = JSON.parse(raw) as Omit<WorkspaceData, "membership"> & { membership: [string, string[]][] };
    if (!Array.isArray(snap.documents) || !Array.isArray(snap.tree)) return null;
    return { ...snap, membership: new Map(snap.membership ?? []) };
  } catch {
    return null;
  }
}
