/**
 * A paper shared before the `pap-` prefix (0.9.12) lists as a note for its people.
 * The owner's app moves each such paper to a prefixed key on start. It never fails
 * the start: a relay error is logged, and signed out it stops quietly, so the next
 * start tries again.
 */
import { RelaySignedOutError } from "./relay-share-client";

export async function rekeyOldPapers(
  keys: { oldKeyed(): Promise<string[]> },
  relay: { rekeyPaper(paperId: string): Promise<void> },
  warn: (error: unknown) => void,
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
      await relay.rekeyPaper(id);
    } catch (error) {
      if (error instanceof RelaySignedOutError) return;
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
): () => void {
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
  return auth.onChange((user) => {
    if (user) start();
  });
}
