/**
 * Work not yet on disk, counted across screens (S13). A screen that saves in
 * the background registers how many changes it still holds; "Update now"
 * waits for them before the app restarts, and asks if some never land.
 */
type Source = () => number;

const sources = new Set<Source>();

/** Adds a source of unsaved changes. Returns the function that removes it. */
export function registerUnsavedWork(source: Source): () => void {
  sources.add(source);
  return () => {
    sources.delete(source);
  };
}

/** Unsaved changes across every source. One that throws counts as one, never none. */
export function unsavedWorkCount(): number {
  let total = 0;
  for (const source of sources) {
    try {
      total += Math.max(0, source());
    } catch {
      total += 1;
    }
  }
  return total;
}

/**
 * Waits up to `timeoutMs` for the unsaved count to reach zero, checking every
 * `stepMs`. Returns what is still unsaved at the end.
 */
export async function settleUnsavedWork({
  timeoutMs = 3000,
  stepMs = 100,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: { timeoutMs?: number; stepMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<number> {
  let left = unsavedWorkCount();
  for (let waited = 0; left > 0 && waited < timeoutMs; waited += stepMs) {
    await sleep(stepMs);
    left = unsavedWorkCount();
  }
  return left;
}

/** The body of the "update anyway?" question. */
export function unsavedUpdateText(count: number): string {
  const what = count === 1 ? "1 change is" : `${count} changes are`;
  return `${what} not saved yet. Updating restarts WeaveForge, and an unsaved change may be lost.`;
}
