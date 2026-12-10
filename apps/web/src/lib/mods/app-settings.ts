import type { IWorkspaceFs } from "@weaveforge/core";
import type { ModFiles } from "@weaveforge/mod-api";

import type { ModSwitches } from "./runtime";

/** "Allow community mods" in the workspace settings file. */
export const ALLOW_MODS_KEY = ["mods", "allowCommunity"] as const;
/** The ids of the mods that are turned on. */
export const ENABLED_MODS_KEY = ["mods", "enabled"] as const;

/** Where a mod's own key (`mods.<id>.<key>`, from the mod API) is kept. */
export function modDataPath(key: string): string[] | null {
  const match = /^mods\.([a-z0-9][a-z0-9-]*)\.(.+)$/.exec(key);
  return match ? ["modData", match[1]!, match[2]!] : null;
}

export function readModSwitches(get: (key: readonly string[]) => unknown): ModSwitches {
  const enabled = get(ENABLED_MODS_KEY);
  return {
    allowCommunityMods: get(ALLOW_MODS_KEY) === true,
    enabled: Array.isArray(enabled) ? enabled.filter((id): id is string => typeof id === "string") : [],
  };
}

/** The workspace folder as the mod loader reads it. */
export function modFilesOf(fs: Pick<IWorkspaceFs, "list" | "readText">): ModFiles {
  return {
    async listDirs(dir) {
      const entries = await fs.list(dir).catch(() => []);
      return entries.filter((e) => e.kind === "dir").map((e) => e.path.slice(e.path.lastIndexOf("/") + 1));
    },
    readText: (path) => fs.readText(path).catch(() => null),
  };
}
