/**
 * Bundle entry point for `build-shim.mjs`. Statically imports the generated
 * Tauri bindings so `window.weaveforge` is installed synchronously before page
 * boot scripts run. Unit tests import `inject.ts` directly and never load
 * `bindings.ts`.
 */

import type { DesktopBridge } from "@/lib/desktop/desktop-bridge";
import { commands as generated } from "./bindings";
import { hideSystemMenu, install, type ShellInfo } from "./inject";
import { listen } from "./tauri-core";

const shellInfo = (globalThis as { __WEAVEFORGE_SHELL__?: ShellInfo })
  .__WEAVEFORGE_SHELL__;
if (shellInfo) {
  // Bubble phase, so the page's own menus see the event first.
  globalThis.addEventListener("contextmenu", (event) =>
    hideSystemMenu(event, globalThis.getSelection?.()?.toString() ?? ""),
  );
  install(globalThis as { weaveforge?: DesktopBridge }, shellInfo, {
    commands: generated,
    listen,
  });
}
