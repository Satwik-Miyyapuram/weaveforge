"use client";

/**
 * Whether the ink palette is folded (I22). Kept in the workspace settings file
 * with the other ink prefs, so the fold survives a reload and follows the
 * workspace to another device.
 */
import { useCallback, useSyncExternalStore } from "react";

import { workspaceSettings } from "@/features/settings/application/workspace-settings";

export const PALETTE_FOLDED_KEY = ["ink", "paletteFolded"] as const;

export function readPaletteFolded(): boolean {
  return workspaceSettings.get(PALETTE_FOLDED_KEY) === true;
}

export function setPaletteFolded(folded: boolean): void {
  workspaceSettings.set(PALETTE_FOLDED_KEY, folded);
}

const subscribe = (listener: () => void) => workspaceSettings.subscribe(listener);

export function usePaletteFolded(): [boolean, () => void] {
  const folded = useSyncExternalStore(subscribe, readPaletteFolded, () => false);
  const toggle = useCallback(() => setPaletteFolded(!readPaletteFolded()), []);
  return [folded, toggle];
}
