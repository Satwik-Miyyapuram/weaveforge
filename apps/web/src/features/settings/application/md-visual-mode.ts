"use client";

/**
 * Whether Markdown editors show Live Preview; one choice per workspace, kept in its
 * settings file like the ink bar's choices.
 */
import { useCallback, useSyncExternalStore } from "react";
import { workspaceSettings } from "./workspace-settings";

export const MD_VISUAL_KEY = ["editor", "mdVisual"] as const;
/** Only `true` turns it on; a missing or odd value is off. */
export const readMdVisual = (): boolean => workspaceSettings.get(MD_VISUAL_KEY) === true;
export function setMdVisual(on: boolean): void { workspaceSettings.set(MD_VISUAL_KEY, on); }
const subscribe = (listener: () => void) => workspaceSettings.subscribe(listener);
/** The current choice and its setter, live across every editor. */
export function useMdVisualMode(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, readMdVisual, () => false);
  return [on, useCallback((next: boolean) => setMdVisual(next), [])];
}
