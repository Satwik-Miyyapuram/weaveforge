/**
 * 0.9.12 Home "Continue": the last papers, notes and runs opened, per project.
 * Kept on this device only: it changes on every open, so it stays out of the
 * workspace's settings file and its git history.
 */
import { emitModEvent } from "@/lib/mods/mod-events";
import { readStoredJson, writeStoredJson } from "@/lib/safe-storage";

export type OpenedKind = "paper" | "note" | "experiment";

export interface OpenedItem {
  kind: OpenedKind;
  href: string;
  title: string;
  /** ISO time it was opened. */
  at: string;
}

const KEY = "wf:home:recent";
/** Kept per project; Home shows the first three. */
const KEEP = 8;
const SHOW = 3;

function isItem(x: unknown): x is OpenedItem {
  const i = x as OpenedItem | null;
  return !!i && typeof i.href === "string" && typeof i.title === "string" && typeof i.kind === "string" && typeof i.at === "string";
}

function readAll(): Record<string, OpenedItem[]> {
  const all = readStoredJson<unknown>(KEY, {});
  return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, OpenedItem[]>) : {};
}

export function listOpened(projectId: string): OpenedItem[] {
  const list = readAll()[projectId];
  return Array.isArray(list) ? list.filter(isItem).slice(0, SHOW) : [];
}

export function recordOpened(
  projectId: string | null | undefined,
  item: Omit<OpenedItem, "at">,
  now: () => Date = () => new Date(),
): void {
  const title = item.title.trim();
  if (!projectId || !title) return;
  const all = readAll();
  const prev = Array.isArray(all[projectId]) ? all[projectId].filter(isItem) : [];
  all[projectId] = [{ ...item, title, at: now().toISOString() }, ...prev.filter((i) => i.href !== item.href)].slice(0, KEEP);
  writeStoredJson(KEY, all);
  emitModEvent("file:opened", {
    kind: item.kind,
    href: item.href,
    title,
    path: `${title}${item.kind === "paper" ? ".pdf" : ".md"}`,
  });
}
