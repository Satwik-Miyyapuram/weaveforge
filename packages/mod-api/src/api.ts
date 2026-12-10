import type { AiToolName } from "@weaveforge/core";
import type { ModPermission } from "./manifest.js";

/** Removes whatever a register call added. */
export type Disposer = () => void;

/**
 * What a mod gets in `onload`. Workspace reads and writes go through the same
 * tool layer the MCP plugin uses, so a mod can do what the MCP plugin can and
 * no logic is written twice. Writes are suggestions the user approves.
 */
export interface ModApi {
  /** Calls an MCP tool by name; rejects when the mod lacks its permission. */
  tools: {
    call(name: AiToolName, input: Record<string, unknown>): Promise<unknown>;
  };
  ui: {
    registerCommand(command: { id: string; label: string; run: () => void }): Disposer;
    registerContextMenu(menu: {
      id: string;
      selector: string;
      items: (target: Element) => readonly { id: string; label: string; onSelect?: () => void }[];
    }): Disposer;
  };
  /** The mod's own settings, namespaced under its id in the workspace settings.json. */
  settings: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
}

/** The permission a tool call needs: suggestions write, everything else reads. */
export function toolPermission(name: AiToolName): ModPermission {
  return name.startsWith("suggest_") ? "files:write" : "files:read";
}
