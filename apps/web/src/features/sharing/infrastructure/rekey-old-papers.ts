/**
 * A paper shared before the `pap-` prefix (0.9.12) lists as a note for its people.
 * The owner's app moves each such paper to a prefixed key on start. It never fails
 * the start: a relay error is logged, and signed out it stops quietly, so the next
 * start tries again.
 */
import { RelaySignedOutError } from "./relay-share-client";
import { isNoActiveProject } from "@/backend/providers/files/active-project-folder";

export async function rekeyOldPapers(
  keys: { oldKeyed(): Promise<string[]> },
  relay: { rekeyPaper(paperId: string): Promise<void> },
  warn: (error: unknown) => void,
  // Papers live in their project's folder: one not in the open project waits for it,
  // since re-keying it now would share an empty copy.
  inOpenProject: (paperId: string) => Promise<boolean> = async () => true,
): Promise<void> {
  let ids: string[];
  try {
    ids = await keys.oldKeyed();
  } catch (error) {
    warn(error);
    return;
  }
  for (const id of ids) {
    try {
      if (await inOpenProject(id)) await relay.rekeyPaper(id);
    } catch (error) {
      // Signed out or no project open: the next sign-in or project open tries again.
      if (error instanceof RelaySignedOutError || isNoActiveProject(error)) return;
      warn(error);
    }
  }
}

/**
 * Runs the re-key now and again on every sign-in: a start while signed out stops
 * quietly, so without this the next try would be the next start. One run at a time.
 * Returns the stop for the sign-in listener.
 */
export function rekeyOnSignIn(
  auth: { onChange(cb: (user: unknown) => void): () => void },
  run: () => Promise<void>,
): { stop: () => void; now: () => void } {
  let running = false;
  const start = () => {
    if (running) return;
    running = true;
    void run()
      .catch(() => {})
      .finally(() => {
        running = false;
      });
  };
  start();
  const stop = auth.onChange((user) => {
    if (user) start();
  });
  return { stop, now: start };
}
