/**
 * The app's one mod runtime, wired to the open workspace folder, the
 * workspace settings file and the MCP tool layer.
 */
import { hasPermission, type ModPlatform } from "@weaveforge/mod-api";

import { getContainer } from "@/bootstrap";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { activeWorkspaceFs } from "@/features/workspace/application/workspace-folder";
import { registerSessionReset } from "@/lib/cache/parts";
import { isAndroidApp } from "@/lib/client-runtime-recovery";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { logToApp } from "@/lib/error-report/app-log";

import { modDataPath, modFilesOf, readModSwitches } from "./app-settings";
import { createAppModHost } from "./host";
import { createModRuntime, type ModRuntime } from "./runtime";
import { createModToolBridge } from "./tool-bridge";

function platform(): ModPlatform {
  if (desktop()) return "desktop";
  if (isAndroidApp()) return "phone";
  return "web";
}

/**
 * Evaluates an enabled community mod bundle as an in-process ES module from a
 * blob URL. Community mods are full-trust code gated behind explicit opt-in
 * (`allowCommunityMods` in Settings → Mods, where users are warned).
 */
async function importCode(code: string): Promise<unknown> {
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return await import(/* webpackIgnore: true */ url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function addStyle(modId: string, css: string): () => void {
  const style = document.createElement("style");
  style.dataset.mod = modId;
  style.textContent = css;
  document.head.append(style);
  return () => style.remove();
}

let runtime: ModRuntime | null = null;
let resetRegistered = false;

export function appModRuntime(): ModRuntime {
  if (runtime) return runtime;
  if (!resetRegistered) {
    resetRegistered = true;
    registerSessionReset(() => {
      runtime?.reset();
    });
  }
  runtime = createModRuntime({
    files: () => {
      const fs = activeWorkspaceFs();
      return fs ? modFilesOf(fs) : null;
    },
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0",
    platform: platform(),
    switches: () => readModSwitches((key) => workspaceSettings.get(key)),
    host: (manifest, report) => {
      // Resolve the container dynamically on each mod start so session resets
      // or container rebuilds never leave mods talking to a disposed container.
      const ai = getContainer().aiAssistant;
      const bridge = createModToolBridge({ ai, host: ai, workspaceName: "WeaveForge" });
      return createAppModHost({
        callTool: bridge(manifest.id, { canWrite: hasPermission(manifest.permissions, "workspace:write") }),
        getSetting: (key) => {
          const path = modDataPath(key);
          return path ? workspaceSettings.get(path) : undefined;
        },
        setSetting: (key, value) => {
          const path = modDataPath(key);
          if (path) workspaceSettings.set(path, value);
        },
        reportError: (modId, error) => {
          report(error);
          logToApp({ level: "error", source: `mod:${modId}`, message: error instanceof Error ? error.message : String(error) });
        },
      });
    },
    importCode,
    obsidianModules: async () => {
      const [cmView, cmState, cmLanguage] = await Promise.all([
        import("@codemirror/view"),
        import("@codemirror/state"),
        import("@codemirror/language"),
      ]);
      return {
        "@codemirror/view": cmView,
        "@codemirror/state": cmState,
        "@codemirror/language": cmLanguage,
      };
    },
    addStyle,
  });
  return runtime;
}
