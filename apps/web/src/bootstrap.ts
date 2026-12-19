/**
 * Thin composition-root entry.
 *
 * Login / privacy disclaimer use `@/light-bootstrap` (auth + settings only).
 * After disclaimer acceptance, call `ensureContainer()` once — it dynamically
 * imports the heavy create path. Sync `getContainer()` is safe only after that.
 */

import type { AppContainer } from "@/container/facades";
import { readBackendConfig } from "@/backend/parts";
import { readStorageConfig } from "@/storage/config";
import { createRebuildSlot } from "@/container/rebuild-slot";
import { loadCore } from "@/lib/rust-core";

export type { AppContainer };
export type Container = AppContainer;

function containerKey(): string {
  return `${readBackendConfig().provider}:${readStorageConfig().provider}`;
}

const slot = createRebuildSlot(async () => {
  const { createAppContainer } = await import("./create-app-container");
  return createAppContainer();
});

/**
 * Loads and caches the full AppContainer (dynamic import of create-app-container).
 * Call after privacy disclaimer acceptance (and from auth only if light path is insufficient).
 *
 * A container is rebuilt whenever the backend or storage provider changes — a
 * self-hoster switching from PostgREST to their own Postgres, a desktop build
 * changing storage tier. The previous one is disposed once the new one is
 * built: it holds two dozen repository-cache registrations, a session-reset
 * hook and a joined private realtime channel, and dropping the reference
 * released none of them. Overlapping builds leave only the newest installed.
 */
export async function ensureContainer(): Promise<AppContainer> {
  if (testContainer) return testContainer;
  // containerKey reads storage config through the Rust core, so it must be loaded first.
  await loadCore();
  return (await slot.ensure(containerKey())).container;
}

let testContainer: AppContainer | null = null;

/** @internal for tests: a stand-in container `getContainer()` and `ensureContainer()` return, or null to clear it. */
export function setContainerForTests(container: AppContainer | null): void {
  testContainer = container;
}

/** Sync accessor — throws if `ensureContainer()` has not completed for the current config. */
export function getContainer(): AppContainer {
  if (testContainer) return testContainer;
  const built = slot.get(containerKey());
  if (built) return built.container;
  throw new Error(
    "App container not ready. Call ensureContainer() after disclaimer acceptance.",
  );
}
