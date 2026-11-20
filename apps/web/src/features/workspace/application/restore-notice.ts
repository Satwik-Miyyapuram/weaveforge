/** What the shell shows when the remembered workspace folder would not reconnect at startup. */
export interface RestoreNotice {
  title: string;
  body: string;
}

/** The notice for a failed reconnect; none when the folder came back or none was remembered. */
export function restoreNotice(failed: boolean): RestoreNotice | null {
  if (!failed) return null;
  return {
    title: "Workspace folder missing",
    body: "The workspace folder you used last time could not be found, so it is not connected. Reconnect it, or dismiss this notice.",
  };
}
