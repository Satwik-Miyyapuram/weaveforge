import type { IWorkspaceFs } from "@weaveforge/core";

/**
 * Old item ids (0.9.8 and older stamped `weaveforge-id`) to the paths their files are known
 * by now, for the folders opened this session (see item-id-strip). A link, tab or SDK call
 * that still names an old id finds the item through it.
 */
let known: ReadonlyMap<string, string> = new Map();

export function rememberItemIds(map: Record<string, string>): void {
  const next = new Map(known);
  for (const [id, path] of Object.entries(map)) next.set(id, path);
  known = next;
}

export function legacyItemIds(): ReadonlyMap<string, string> {
  return known;
}

/**
 * Per workspace fs, per id a caller made up for a new item (a domain uuid), the path its file
 * took. Shared by every repository on that fs, so a list made by one and named by another
 * (adding a member) is found the same way; another fs (another workspace) never sees it.
 */
const minted = new WeakMap<IWorkspaceFs, Map<string, string>>();

export function aliasItem(fs: IWorkspaceFs, id: string, path: string): void {
  let aliases = minted.get(fs);
  if (!aliases) minted.set(fs, (aliases = new Map()));
  aliases.set(id, path);
}

export function forgetItemAlias(fs: IWorkspaceFs, id: string): void {
  minted.get(fs)?.delete(id);
}

/** The path `id` stands for on `fs`: a minted id's file, an old id's file, else `id` itself. */
export function itemKey(fs: IWorkspaceFs, id: string): string {
  return minted.get(fs)?.get(id) ?? known.get(id) ?? id;
}
