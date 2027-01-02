import type { AiToolName } from "@weaveforge/core";
import {
  type Disposer,
  type ModApi,
  type ModCanvasesApi,
  type ModCodeBlock,
  type ModCommand,
  type ModContextMenu,
  type ModDetailSection,
  type ModEventName,
  type ModExperimentsApi,
  type ModExporter,
  type ModFileView,
  type ModHomeCard,
  type ModImporter,
  type ModLogbookApi,
  type ModModalOptions,
  type ModNotesApi,
  type ModPage,
  type ModPaletteProvider,
  type ModPapersApi,
  type ModPlanApi,
  type ModProjectsApi,
  type ModReadingListsApi,
  type ModRelationsApi,
  type ModReportApi,
  type ModSearchApi,
  type ModSidePanel,
  type ModStatusBarItem,
  type ModTagsApi,
  type ModThemeRegistration,
  type ModToastAction,
  type ModToolbarButton,
  type ModWorkspaceFsApi,
  type Mount,
  toolPermission,
} from "./api.js";
import { hasPermission, type ModManifest, type ModPermission } from "./manifest.js";

/**
 * What the app gives a mod's API: its registries, domain facades, event bus,
 * theme registry, network layer, and settings file.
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
  // --- Expanded Universal Mod API host hooks (optional for backward compatibility with minimal test hosts) ---
  registerDetailSection?(section: ModDetailSection): Disposer;
  registerPaletteProvider?(provider: ModPaletteProvider): Disposer;
  registerStatusBarItem?(item: ModStatusBarItem): Disposer;
  registerTheme?(theme: ModThemeRegistration): Disposer;
  navigate?(path: string): void;
  toast?(message: string, action?: ModToastAction): void;
  openModal?(options: ModModalOptions): Disposer;
  onEvent?(event: ModEventName, handler: (payload: unknown) => void): Disposer;
  networkFetch?(url: string, init?: RequestInit): Promise<Response>;
  papers?: ModPapersApi;
  notes?: ModNotesApi;
  canvases?: ModCanvasesApi;
  readingLists?: ModReadingListsApi;
  relations?: ModRelationsApi;
  experiments?: ModExperimentsApi;
  plan?: ModPlanApi;
  logbook?: ModLogbookApi;
  report?: ModReportApi;
  tags?: ModTagsApi;
  projects?: ModProjectsApi;
  search?: ModSearchApi;
  workspace?: ModWorkspaceFsApi;
}

/** Rejects path traversal and `.weaveforge/local` secret paths on `api.workspace`. */
export function assertSafeWorkspacePath(raw: string): string {
  const normalized = raw.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Workspace path must be relative: ${raw}`);
  }
  const parts = normalized.split("/").filter((p) => p.length > 0 && p !== ".");
  if (parts.some((p) => p === "..")) {
    throw new Error(`Workspace path cannot climb outside the workspace: ${raw}`);
  }
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]?.toLowerCase() === ".weaveforge" && parts[i + 1]?.toLowerCase() === "local") {
      throw new Error("Access to .weaveforge/local/ is restricted");
    }
  }
  return parts.join("/");
}

/**
 * The API one mod sees, built over the host. Checks permissions, keeps the mod's
 * ids and settings apart from other mods', reports a callback that throws instead
 * of letting it reach the app, and records every registration so `disposeAll` can
 * remove what is left when the mod stops.
 */
export function createModApi(manifest: ModManifest, host: ModHost): { api: ModApi; disposeAll: () => void } {
  const modId = manifest.id;
  const live = new Set<Disposer>();
  const report = (error: unknown) => host.reportError(modId, error);

  function requirePerm(needed: ModPermission, action: string): void {
    if (!hasPermission(manifest.permissions, needed)) {
      throw new Error(`${manifest.name} needs the ${needed} permission to ${action}`);
    }
  }

  function isThenable(value: unknown): value is PromiseLike<unknown> {
    return (
      (typeof value === "object" || typeof value === "function") &&
      value !== null &&
      typeof (value as { then?: unknown }).then === "function"
    );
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

  function needHost<T>(impl: T | undefined, name: string): T {
    if (!impl) throw new Error(`${name} is not available in this host`);
    return impl;
  }

  const own = (id: string) => `${modId}:${id}`;
  const noopDispose: Disposer = () => {};

  const read = <A extends unknown[], R>(
    getImpl: () => ((...args: A) => Promise<R>) | undefined,
    label: string,
  ) => {
    return async (...args: A): Promise<R> => {
      requirePerm("workspace:read", label);
      return needHost(getImpl(), label)(...args);
    };
  };

  const write = <A extends unknown[], R>(
    getImpl: () => ((...args: A) => Promise<R>) | undefined,
    label: string,
  ) => {
    return async (...args: A): Promise<R> => {
      requirePerm("workspace:write", label);
      return needHost(getImpl(), label)(...args);
    };
  };

  const api: ModApi = {
    id: modId,
    tools: {
      async call(name, input) {
        const needed = toolPermission(name);
        if (!hasPermission(manifest.permissions, needed)) {
          throw new Error(`${manifest.name} needs the ${needed} permission to call ${name}`);
        }
        return host.callTool(name, input);
      },
    },
    papers: {
      list: read(() => host.papers?.list, "list papers"),
      get: read(() => host.papers?.get, "read a paper"),
      add: write(() => host.papers?.add, "add a paper"),
      importRef: write(() => host.papers?.importRef, "import a paper"),
      update: write(() => host.papers?.update, "update a paper"),
      remove: write(() => host.papers?.remove, "delete a paper"),
      hasPdf: read(() => host.papers?.hasPdf, "check paper PDF"),
      attachPdf: write(() => host.papers?.attachPdf, "attach a paper PDF"),
      getAnnotations: read(() => host.papers?.getAnnotations, "read paper annotations"),
      addAnnotation: write(() => host.papers?.addAnnotation, "add a paper annotation"),
    },
    notes: {
      list: read(() => host.notes?.list, "list notes"),
      get: read(() => host.notes?.get, "read a note"),
      create: write(() => host.notes?.create, "create a note"),
      update: write(() => host.notes?.update, "update a note"),
      rename: write(() => host.notes?.rename, "rename a note"),
      remove: write(() => host.notes?.remove, "delete a note"),
    },
    canvases: {
      list: read(() => host.canvases?.list, "list canvases"),
      get: read(() => host.canvases?.get, "read a canvas"),
      create: write(() => host.canvases?.create, "create a canvas"),
      update: write(() => host.canvases?.update, "update a canvas"),
      remove: write(() => host.canvases?.remove, "delete a canvas"),
    },
    readingLists: {
      list: read(() => host.readingLists?.list, "list reading lists"),
      get: read(() => host.readingLists?.get, "read a reading list"),
      create: write(() => host.readingLists?.create, "create a reading list"),
      update: write(() => host.readingLists?.update, "update a reading list"),
      remove: write(() => host.readingLists?.remove, "delete a reading list"),
      listItems: read(() => host.readingLists?.listItems, "list reading list items"),
      addItem: write(() => host.readingLists?.addItem, "add an item to a reading list"),
      removeItem: write(() => host.readingLists?.removeItem, "remove an item from a reading list"),
    },
    relations: {
      list: read(() => host.relations?.list, "list relations"),
      add: write(() => host.relations?.add, "add a relation"),
      remove: write(() => host.relations?.remove, "remove a relation"),
    },
    experiments: {
      list: read(() => host.experiments?.list, "list experiments"),
      get: read(() => host.experiments?.get, "read an experiment"),
      create: write(() => host.experiments?.create, "create an experiment"),
      update: write(() => host.experiments?.update, "update an experiment"),
      remove: write(() => host.experiments?.remove, "delete an experiment"),
      getMetrics: read(() => host.experiments?.getMetrics, "read experiment metrics"),
    },
    plan: {
      list: read(() => host.plan?.list, "list milestones"),
      get: read(() => host.plan?.get, "read a milestone"),
      create: write(() => host.plan?.create, "create a milestone"),
      update: write(() => host.plan?.update, "update a milestone"),
      setStatus: write(() => host.plan?.setStatus, "update milestone status"),
      remove: write(() => host.plan?.remove, "delete a milestone"),
    },
    logbook: {
      list: read(() => host.logbook?.list, "list logbook entries"),
      get: read(() => host.logbook?.get, "read a logbook entry"),
      create: write(() => host.logbook?.create, "create a logbook entry"),
      update: write(() => host.logbook?.update, "update a logbook entry"),
      remove: write(() => host.logbook?.remove, "delete a logbook entry"),
    },
    report: {
      listSections: read(() => host.report?.listSections, "list report sections"),
      getSection: read(() => host.report?.getSection, "read a report section"),
      createSection: write(() => host.report?.createSection, "create a report section"),
      updateSection: write(() => host.report?.updateSection, "update a report section"),
      removeSection: write(() => host.report?.removeSection, "delete a report section"),
    },
    tags: {
      list: read(() => host.tags?.list, "list tags"),
      add: write(() => host.tags?.add, "add a tag"),
      remove: write(() => host.tags?.remove, "remove a tag"),
    },
    projects: {
      current: read(() => host.projects?.current, "read the current project"),
      list: read(() => host.projects?.list, "list projects"),
      create: write(() => host.projects?.create, "create a project"),
      switch: write(() => host.projects?.switch, "switch projects"),
    },
    search: {
      query: read(() => host.search?.query, "search the workspace"),
    },
    workspace: {
      async readText(path) {
        requirePerm("workspace:read", "read a workspace file");
        return needHost(host.workspace, "workspace").readText(assertSafeWorkspacePath(path));
      },
      async writeText(path, text) {
        requirePerm("workspace:write", "write a workspace file");
        return needHost(host.workspace, "workspace").writeText(assertSafeWorkspacePath(path), text);
      },
      async readBytes(path) {
        requirePerm("workspace:read", "read a workspace file");
        return needHost(host.workspace, "workspace").readBytes(assertSafeWorkspacePath(path));
      },
      async writeBytes(path, bytes) {
        requirePerm("workspace:write", "write a workspace file");
        return needHost(host.workspace, "workspace").writeBytes(assertSafeWorkspacePath(path), bytes);
      },
      async list(dir = "") {
        requirePerm("workspace:read", "list workspace files");
        return needHost(host.workspace, "workspace").list(dir ? assertSafeWorkspacePath(dir) : "");
      },
      async stat(path) {
        requirePerm("workspace:read", "stat a workspace file");
        return needHost(host.workspace, "workspace").stat(assertSafeWorkspacePath(path));
      },
      async rename(from, to) {
        requirePerm("workspace:write", "rename a workspace file");
        return needHost(host.workspace, "workspace").rename(
          assertSafeWorkspacePath(from),
          assertSafeWorkspacePath(to),
        );
      },
      async remove(path) {
        requirePerm("workspace:write", "delete a workspace file");
        return needHost(host.workspace, "workspace").remove(assertSafeWorkspacePath(path));
      },
    },
    ui: {
      registerCommand: (c) => track(host.registerCommand({ ...c, id: own(c.id), run: guard(c.run, undefined) })),
      registerContextMenu: (m) => track(host.registerContextMenu({ ...m, id: own(m.id), items: guard(m.items, []) })),
      registerToolbarButton: (b) => track(host.registerToolbarButton({ ...b, id: own(b.id), run: guard(b.run, undefined) })),
      registerHomeCard: (c) => track(host.registerHomeCard({ ...c, id: own(c.id), mount: guardMount(c.mount) })),
      registerSidePanel: (p) => track(host.registerSidePanel({ ...p, id: own(p.id), mount: guardMount(p.mount) })),
      registerPage: (p) => track(host.registerPage({ ...p, id: own(p.id), mount: guardMount(p.mount) })),
      registerDetailSection: (s) =>
        host.registerDetailSection
          ? track(host.registerDetailSection({ ...s, id: own(s.id), mount: guardMount(s.mount) }))
          : noopDispose,
      registerPaletteProvider: (p) =>
        host.registerPaletteProvider
          ? track(
              host.registerPaletteProvider({
                id: own(p.id),
                search: guardAsync((q) => p.search(q)),
              }),
            )
          : noopDispose,
      registerStatusBarItem: (item) =>
        host.registerStatusBarItem
          ? track(host.registerStatusBarItem({ ...item, id: own(item.id), mount: guardMount(item.mount) }))
          : noopDispose,
      navigate: (path) => {
        host.navigate?.(path);
      },
      toast: (message, action) => {
        host.toast?.(message, action ? { ...action, run: guard(action.run, undefined) } : undefined);
      },
      openModal: (options) =>
        host.openModal
          ? track(host.openModal({ title: options.title, mount: guardMount(options.mount) }))
          : noopDispose,
    },
    themes: {
      register: (theme) => {
        requirePerm("ui:theme", "register a theme");
        return host.registerTheme
          ? track(host.registerTheme({ ...theme, id: own(theme.id) }))
          : noopDispose;
      },
    },
    events: {
      on: (event, handler) =>
        host.onEvent ? track(host.onEvent(event, guard(handler, undefined))) : noopDispose,
    },
    network: {
      async fetch(url, init) {
        const parseAllowedUrl = (rawUrl: string): { parsed: URL; hostName: string } => {
          try {
            const parsed = new URL(rawUrl);
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
              throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
            }
            const hostName = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
            return { parsed, hostName };
          } catch (err) {
            throw err instanceof Error ? err : new Error(`Invalid URL: ${rawUrl}`);
          }
        };

        const fn = host.networkFetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
        const requestedRedirect = init?.redirect ?? "follow";
        let { parsed: currentParsed, hostName } = parseAllowedUrl(url);
        requirePerm(`network:${hostName}`, `fetch ${hostName}`);

        if (requestedRedirect === "error" || requestedRedirect === "manual") {
          return fn(url, { ...init, redirect: requestedRedirect });
        }

        const MAX_REDIRECTS = 5;
        let currentUrl = url;
        let currentInit: RequestInit = { ...init, redirect: "manual" };

        for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
          const res = await fn(currentUrl, currentInit);
          const isRedirect =
            res.status === 301 ||
            res.status === 302 ||
            res.status === 303 ||
            res.status === 307 ||
            res.status === 308;
          const location = isRedirect ? res.headers.get("location") : null;
          if (!isRedirect || !location) return res;

          if (hops === MAX_REDIRECTS) {
            void res.body?.cancel?.().catch(() => {});
            throw new Error("Too many redirects");
          }

          let nextHref: string;
          try {
            nextHref = new URL(location, currentUrl).href;
          } catch {
            void res.body?.cancel?.().catch(() => {});
            throw new Error(`Invalid redirect URL: ${location}`);
          }
          const next = parseAllowedUrl(nextHref);
          requirePerm(`network:${next.hostName}`, `fetch ${next.hostName}`);
          void res.body?.cancel?.().catch(() => {});

          const method = (currentInit.method ?? "GET").toUpperCase();
          const downgradeToGet =
            res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST");
          const crossOrigin = next.parsed.origin !== currentParsed.origin;

          let nextHeaders = currentInit.headers;
          if (nextHeaders && (crossOrigin || downgradeToGet)) {
            const headers = new Headers(nextHeaders);
            if (crossOrigin) {
              headers.delete("authorization");
              headers.delete("cookie");
              headers.delete("proxy-authorization");
            }
            if (downgradeToGet) {
              headers.delete("content-type");
              headers.delete("content-length");
            }
            nextHeaders = headers;
          }

          currentInit = {
            ...currentInit,
            ...(downgradeToGet ? { method: "GET", body: undefined } : {}),
            ...(nextHeaders !== undefined ? { headers: nextHeaders } : {}),
            redirect: "manual",
          };
          currentParsed = next.parsed;
          currentUrl = nextHref;
        }
        throw new Error("Too many redirects");
      },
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
