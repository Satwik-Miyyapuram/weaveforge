import { forgetVaultTexts } from "@/features/workspace/infrastructure/vault-read-cache";
import { clearBlobFetchCache } from "@/lib/cache/parts-1";
import type { DesktopBridge } from "@/lib/desktop/desktop-bridge";
import { startInputIdleWatch } from "@/lib/desktop/input-idle";

/** The page's input-idle watch is started once and lives as long as the page. */
let watched = false;

/**
 * After 30 s without input the shell drops WebView2 to its lower memory level,
 * and the fetched-blob and folder-text caches are let go; both refill on the next read.
 */
export function onInputIdle(shell: DesktopBridge, idle: boolean): void {
  shell.setInputIdle?.(idle);
  if (!idle) return;
  clearBlobFetchCache();
  forgetVaultTexts();
}

/** One watch per page: a second container (HMR) must not stack another. */
export function watchInputIdle(shell: DesktopBridge): void {
  if (watched) return;
  watched = true;
  startInputIdleWatch((idle) => onInputIdle(shell, idle));
}
