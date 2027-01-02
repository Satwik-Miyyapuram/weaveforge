/**
 * The two `@tauri-apps/api` calls the shell bridge needs, without the package.
 * Talks to the injected `__TAURI_INTERNALS__` directly, as the package does.
 */

/** Extra options forwarded to Tauri's invoke (e.g. headers on binary requests). */
export interface InvokeOptions {
  headers?: Record<string, string>;
}

/** Allowed payload shapes for Tauri 2 `invoke`: JSON object args or raw binary bytes. */
export type InvokeArgs = Record<string, unknown> | Uint8Array | ArrayBuffer;

/** The part of Tauri's injected `__TAURI_INTERNALS__` this file uses. */
export interface TauriInternals {
  invoke(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<unknown>;
  /** Registers a callback Tauri can call by the returned id. */
  transformCallback(cb: (event: { payload: unknown }) => void, once?: boolean): number;
  /** Releases a previously registered callback id from `__TAURI_INTERNALS__`. */
  unregisterCallback?(id: number): void;
}

/** `invoke` and `listen` bound to the given internals; the internals are a parameter so tests can fake them. */
export function tauriCore(internals: TauriInternals | undefined) {
  /** Calls a Tauri command; rejects when the internals are missing. */
  async function invokeCmd<T>(
    cmd: string,
    args?: InvokeArgs,
    options?: InvokeOptions,
  ): Promise<T> {
    if (!internals) throw new Error("Tauri internals are missing");
    return (await (options === undefined
      ? internals.invoke(cmd, args)
      : internals.invoke(cmd, args, options))) as T;
  }
  /** Subscribes to a shell event; resolves to the way to stop listening. */
  async function listenEvent(
    event: string,
    handler: (payload: unknown) => void,
  ): Promise<() => void> {
    if (!internals) throw new Error("Tauri internals are missing");
    const handlerId = internals.transformCallback((e) => handler(e.payload));
    let eventId: number;
    try {
      eventId = await invokeCmd<number>("plugin:event|listen", {
        event,
        target: { kind: "Any" },
        handler: handlerId,
      });
    } catch (error) {
      internals.unregisterCallback?.(handlerId);
      throw error;
    }
    let unlistened = false;
    return () => {
      if (unlistened) return;
      unlistened = true;
      internals.unregisterCallback?.(handlerId);
      void invokeCmd("plugin:event|unlisten", { event, eventId }).catch(() => {});
    };
  }
  return { invoke: invokeCmd, listen: listenEvent };
}

/** The injected internals, read per call so a late injection still works. */
function currentInternals(): TauriInternals | undefined {
  return (globalThis as { __TAURI_INTERNALS__?: TauriInternals })
    .__TAURI_INTERNALS__;
}

/** Calls a Tauri command, as `@tauri-apps/api/core` `invoke` does. */
export function invoke<T>(
  cmd: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
): Promise<T> {
  return tauriCore(currentInternals()).invoke<T>(cmd, args, options);
}

/** Subscribes to a shell event, as `@tauri-apps/api/event` `listen` does. */
export function listen(
  event: string,
  handler: (payload: unknown) => void,
): Promise<() => void> {
  return tauriCore(currentInternals()).listen(event, handler);
}
