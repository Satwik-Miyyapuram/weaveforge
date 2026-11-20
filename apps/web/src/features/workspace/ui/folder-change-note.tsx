"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { onOutsideEditsTakenIn } from "../application/workspace-folder";
import { showToast } from "@/lib/toast/index";

/** How many file names the toast names before it says "and N more". */
const NAMES_SHOWN = 3;

/** The note for edits taken in from the folder with no click, naming up to three files. */
export function folderChangedMessage(count: number, paths: readonly string[] = []): string {
  if (paths.length === 0) return `Folder changed: ${count} file${count === 1 ? "" : "s"} reloaded.`;
  const shown = paths.slice(0, NAMES_SHOWN).join(", ");
  const rest = paths.length - NAMES_SHOWN;
  return rest > 0 ? `Folder changed: ${shown} and ${rest} more reloaded.` : `Folder changed: ${shown} reloaded.`;
}

/** Where "View" goes: the one note taken in, or nowhere when there are several or none known. */
export function viewHref(ids: readonly string[] = []): string | null {
  return ids.length === 1 ? `/notes?page=${encodeURIComponent(ids[0]!)}` : null;
}

/** Say each auto-apply as a toast, with View when one note came in; answers with the way to stop. */
export function noteFolderChanges(
  listen: (listener: (count: number, paths: readonly string[], ids?: readonly string[]) => void) => () => void = onOutsideEditsTakenIn,
  show: (message: string, action?: { label: string; run: () => void }) => void = showToast,
  go?: (href: string) => void,
): () => void {
  return listen((count, paths, ids) => {
    const href = go ? viewHref(ids) : null;
    show(folderChangedMessage(count, paths), href && go ? { label: "View", run: () => go(href) } : undefined);
  });
}

/**
 * Edits made in the connected folder are taken in by themselves; this says so on
 * any screen, not only in Settings, so nothing changes unseen. Paints nothing.
 */
export function FolderChangeNote() {
  const router = useRouter();
  useEffect(() => noteFolderChanges(undefined, undefined, (href) => router.push(href)), [router]);
  return null;
}
