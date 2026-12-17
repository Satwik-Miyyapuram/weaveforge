/**
 * `ink.flowingPages`: whether ink notes flow as one column of A4 sheets whose
 * ink follows its text (plan `ink-flowing-a4.md` §3.7). Off unless the value in
 * the workspace settings file is exactly `true`: anchoring ink to text moved
 * it when the text reflowed, so ink keeps absolute places on paged sheets.
 */
import { useSyncExternalStore } from "react";

import { workspaceSettings } from "@/features/settings/application/workspace-settings";

export const INK_FLOWING_PAGES_KEY = ["ink", "flowingPages"] as const;

export function inkFlowingPages(): boolean {
  return workspaceSettings.get(INK_FLOWING_PAGES_KEY) === true;
}

export function subscribeInkFlowingPages(listener: () => void): () => void {
  return workspaceSettings.subscribe(listener);
}

export function useInkFlowingPages(): boolean {
  return useSyncExternalStore(subscribeInkFlowingPages, inkFlowingPages, () => false);
}
