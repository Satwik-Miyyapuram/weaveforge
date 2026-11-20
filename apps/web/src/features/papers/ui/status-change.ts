/** Runs one reading-status change for a card, a table row or the note. Failures reach the user. */
export interface StatusChangeDeps<P> {
  setStatus: (id: string, status: string) => Promise<P>;
  onReplace: (paper: P) => void;
  notify: (message: string) => void;
  setBusy: (busy: boolean) => void;
}

export async function runStatusChange<P>(deps: StatusChangeDeps<P>, id: string, status: string): Promise<boolean> {
  deps.setBusy(true);
  try {
    deps.onReplace(await deps.setStatus(id, status));
    return true;
  } catch (err) {
    const reason = err instanceof Error ? err.message : "";
    deps.notify(reason ? `Couldn't change status: ${reason}` : "Couldn't change status");
    return false;
  } finally {
    deps.setBusy(false);
  }
}
