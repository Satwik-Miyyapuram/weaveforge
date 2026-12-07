/**
 * 0.9.12 files sharing: "Save a copy" for a note shared with me. The copy is an
 * ordinary note in my workspace with the shared text as it is now; it does not
 * follow later edits.
 */
import { VaultPageValidationError } from "@weaveforge/core";

const TRIES = 50;

/** Adds the copy, taking the first free title of `title`, `title (copy)`, `title (copy 2)`, … Returns its id. */
export async function saveSharedCopy(
  deps: { add(input: { title: string; body: string }): Promise<{ id: string }> },
  title: string,
  body: string,
): Promise<string> {
  const base = title.trim() || "Shared note";
  for (let n = 0; n < TRIES; n += 1) {
    const candidate = n === 0 ? base : n === 1 ? `${base} (copy)` : `${base} (copy ${n})`;
    try {
      return (await deps.add({ title: candidate, body })).id;
    } catch (error) {
      // Only a taken title is retried under the next name.
      const taken = error instanceof VaultPageValidationError && /already exists/.test(error.message);
      if (!taken || n === TRIES - 1) throw error;
    }
  }
  throw new Error("unreachable");
}
