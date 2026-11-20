"use client";

import { useEffect } from "react";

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

/** Say each auto-apply as a toast; answers with the way to stop. */
export function noteFolderChanges(
  listen: (listener: (count: number, paths: readonly string[]) => void) => () => void = onOutsideEditsTakenIn,
  show: (message: string) => void = showToast,
): () => void {
  return listen((count, paths) => show(folderChangedMessage(count, paths)));
}

/**
 * Edits made in the connected folder are taken in by themselves; this says so on
 * any screen, not only in Settings, so nothing changes unseen. Paints nothing.
 */
export function FolderChangeNote() {
  useEffect(() => noteFolderChanges(), []);
  return null;
}
