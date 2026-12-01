import type { AutoSyncState } from "./auto-sync";

/**
 * The toast for a failure: one per distinct message, so a retry that fails the
 * same way stays quiet. A good state forgets the last message.
 */
export function errorToastFor(
  last: string | null,
  state: AutoSyncState,
): { last: string | null; toast: string | null } {
  if (state.kind !== "error") return { last: null, toast: null };
  if (state.message === last) return { last, toast: null };
  return { last: state.message, toast: `Git sync failed: ${state.message}` };
}
