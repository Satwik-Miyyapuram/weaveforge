import type { DesktopAppUpdate } from "@/lib/desktop/desktop-bridge";
import { appUpdateView } from "./app-update-view";

/** What the user has already said about the update notice. */
export interface NoticeMemory {
  /** The release "Later" was pressed for, or null. */
  laterVersion: string | null;
  /** The error the user dismissed, or null. */
  dismissedError: string | null;
  /** The user asked for a check or an install this session. */
  userStarted: boolean;
}

/**
 * Whether the banner shows. A failure is shown only when the user started the
 * check or install it came from, so a background check that cannot reach the
 * updater stays quiet. Each error shows until it is dismissed.
 */
export function shouldShowNotice(status: DesktopAppUpdate, memory: NoticeMemory): boolean {
  const view = appUpdateView(status);
  if (view.error !== null) {
    return memory.userStarted && view.error !== memory.dismissedError;
  }
  if (!view.notice) return false;
  if (status.phase === "available" && memory.laterVersion === status.version) return false;
  return true;
}
