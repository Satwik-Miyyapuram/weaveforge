"use client";

import { MODS_DIR } from "@weaveforge/mod-api";
import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { ModModalHost } from "@/components/mod-modal-host";
import { workspaceSettings } from "@/features/settings/application/workspace-settings";
import { onFolderConnected } from "@/features/workspace/application/workspace-folder";
import { desktop } from "@/lib/desktop/desktop-bridge";

import { readModSwitches } from "./app-settings";
import { emitModEvent } from "./mod-events";

const RELOAD_DELAY_MS = 400;

/**
 * Starts the workspace's mods and restarts them when the folder connects,
 * the mod switches change, or a file under `.weaveforge/mods/` changes.
 */
export function ModsRuntime() {
  const pathname = usePathname();
  useEffect(() => {
    if (pathname) emitModEvent("route:changed", { path: pathname });
  }, [pathname]);

  useEffect(() => {
    let disposed = false;
    let runtime: { reload(): Promise<unknown>; stopAll(): void } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (disposed) return;
        void import("./app-mods").then(({ appModRuntime }) => {
          if (disposed) return;
          runtime = appModRuntime();
          void runtime.reload();
        });
      }, RELOAD_DELAY_MS);
    };
    const switchesNow = () => JSON.stringify(readModSwitches((key) => workspaceSettings.get(key)));
    let switches = switchesNow();
    const stopSettings = workspaceSettings.subscribe(() => {
      const next = switchesNow();
      if (next !== switches) {
        switches = next;
        reload();
      }
    });
    const stopFolder = onFolderConnected(reload);
    const stopWatch =
      desktop()?.onVaultChange((paths) => {
        if (paths.some((p) => p.replace(/\\/g, "/").includes(`${MODS_DIR}/`))) reload();
      }) ?? (() => {});
    reload();
    return () => {
      disposed = true;
      clearTimeout(timer);
      stopSettings();
      stopFolder();
      stopWatch();
      runtime?.stopAll();
    };
  }, []);
  return <ModModalHost />;
}
