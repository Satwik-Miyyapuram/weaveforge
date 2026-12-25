import type { AiToolName } from "@weaveforge/core";
import {
  type Disposer,
  type ModApi,
  type ModCodeBlock,
  type ModCommand,
  type ModContextMenu,
  type ModExporter,
  type ModFileView,
  type ModHomeCard,
  type ModImporter,
  type ModPage,
  type ModSidePanel,
  type ModToolbarButton,
  type Mount,
  toolPermission,
} from "./api.js";
import type { ModManifest } from "./manifest.js";

/**
 * What the app gives a mod's API: its registries, its tool layer and its
 * settings file. Ids arrive already namespaced (`<mod id>:<id>`), except a
 * view's extension and a code block's language, which are what they claim.
 */
export interface ModHost {
  callTool(name: AiToolName, input: Record<string, unknown>): Promise<unknown>;
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): void;
  /** A mod's callback threw; the app shows it on the mod's row in Settings → Mods. */
  reportError(modId: string, error: unknown): void;
  registerCommand(command: ModCommand): Disposer;
  registerContextMenu(menu: ModContextMenu): Disposer;
  registerToolbarButton(button: ModToolbarButton): Disposer;
  registerHomeCard(card: ModHomeCard): Disposer;
  registerSidePanel(panel: ModSidePanel): Disposer;
  registerPage(page: ModPage): Disposer;
  registerView(view: ModFileView): Disposer;
  registerImporter(importer: ModImporter): Disposer;
  registerExporter(exporter: ModExporter): Disposer;
  registerCodeBlock(block: ModCodeBlock): Disposer;
}

/**
 * The API one mod sees, built over the host. Checks tool permissions, keeps
 * the mod's ids and settings apart from other mods', reports a callback that
 * throws instead of letting it reach the app, and records every registration
 * so `disposeAll` can remove what is left when the mod stops.
 */
export function createModApi(manifest: ModManifest, host: ModHost): { api: ModApi; disposeAll: () => void } {
  const modId = manifest.id;
  const live = new Set<Disposer>();
  const report = (error: unknown) => host.reportError(modId, error);

  function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (typeof value === "object" || typeof value === "function") && value !== null && typeof (value as { then?: unknown }).then === "function";
  }

  function guard<A extends unknown[], R>(fn: (...args: A) => R, fallback: R): (...args: A) => R {
    return (...args) => {
      try {
        const result = fn(...args);
        if (isThenable(result)) {
          Promise.resolve(result).catch(report);
        }
        return result;
      } catch (error) {
        report(error);
        return fallback;
      }
    };
  }

  function guardAsync<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>): (...args: A) => Promise<R> {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (error) {
        report(error);
        throw error;
      }
    };
  }

  function guardResult<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    return (...args) => {
      let result: R;
      try {
        result = fn(...args);
      } catch (error) {
        report(error);
        throw error;
      }
      if (isThenable(result)) {
        return Promise.resolve(result).catch((error) => {
          report(error);
          throw error;
        }) as unknown as R;
      }
      return result;
    };
  }

  function guardMount<Ctx>(mount: Mount<Ctx>): Mount<Ctx> {
    return (el, ctx) => {
      try {
        const cleanup = mount(el, ctx);
        if (isThenable(cleanup)) {
          Promise.resolve(cleanup).catch(report);
          return undefined;
        }
        return typeof cleanup === "function" ? guard(cleanup, undefined) : undefined;
      } catch (error) {
        report(error);
        return undefined;
      }
    };
  }

  function track(dispose: Disposer): Disposer {
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      live.delete(once);
      dispose();
    };
    live.add(once);
    return once;
  }

  const own = (id: string) => `${modId}:${id}`;

  const api: ModApi = {
    id: modId,
    tools: {
      async call(name, input) {
        const needed = toolPermission(name);
        if (!manifest.permissions.includes(needed)) {
          throw new Error(`${manifest.name} needs the ${needed} permission to call ${name}`);
        }
        return host.callTool(name, input);
      },
    },
    ui: {
      registerCommand: (c) => track(host.registerCommand({ ...c, id: own(c.id), run: guard(c.run, undefined) })),
      registerContextMenu: (m) => track(host.registerContextMenu({ ...m, id: own(m.id), items: guard(m.items, []) })),
      registerToolbarButton: (b) => track(host.registerToolbarButton({ ...b, id: own(b.id), run: guard(b.run, undefined) })),
      registerHomeCard: (c) => track(host.registerHomeCard({ ...c, id: own(c.id), mount: guardMount(c.mount) })),
      registerSidePanel: (p) => track(host.registerSidePanel({ ...p, id: own(p.id), mount: guardMount(p.mount) })),
      registerPage: (p) => track(host.registerPage({ ...p, id: own(p.id), mount: guardMount(p.mount) })),
    },
    files: {
      registerView: (v) => track(host.registerView({ ...v, mount: guardMount((el, ctx) => v.mount(el, ctx)) })),
      registerImporter: (i) => track(host.registerImporter({ ...i, id: own(i.id), import: guardAsync((file) => i.import(file)) })),
      registerExporter: (e) => track(host.registerExporter({ ...e, id: own(e.id), export: guardResult((note) => e.export(note)) })),
    },
    markdown: {
      registerCodeBlock: (b) => track(host.registerCodeBlock({ ...b, render: guardMount((el, source: string) => b.render(el, source)) })),
    },
    settings: {
      get: (key) => host.getSetting(`mods.${modId}.${key}`),
      set: (key, value) => host.setSetting(`mods.${modId}.${key}`, value),
    },
  };

  return {
    api,
    disposeAll() {
      for (const dispose of [...live]) {
        try {
          dispose();
        } catch (error) {
          report(error);
        }
      }
    },
  };
}
