/**
 * `ink.flowingPages`: whether ink notes flow as one column of A4 sheets whose
 * ink follows its text (plan `ink-flowing-a4.md` §3.7). On unless the value in
 * the workspace settings file is exactly `false`.
 */
import { useSyncExternalStore } from "react";

import { workspaceSettings } from "@/features/settings/application/workspace-settings";

export const INK_FLOWING_PAGES_KEY = ["ink", "flowingPages"] as const;

export function inkFlowingPages(): boolean {
  return workspaceSettings.get(INK_FLOWING_PAGES_KEY) !== false;
}

export function subscribeInkFlowingPages(listener: () => void): () => void {
  return workspaceSettings.subscribe(listener);
}

export function useInkFlowingPages(): boolean {
  return useSyncExternalStore(subscribeInkFlowingPages, inkFlowingPages, () => true);
}
