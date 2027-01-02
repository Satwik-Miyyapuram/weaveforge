import type { Disposer, ModApi } from "./api.js";
import type { ModManifest } from "./manifest.js";
import type { ModModule } from "./loader.js";
import {
  ObsidianKeymap,
  ObsidianMarkdownRenderer,
  ObsidianMenu,
  ObsidianScope,
  createObsidianPlatform,
  installObsidianPrototypes,
  obsidianRequestUrl,
} from "./obsidian-helpers.js";
import {
  BaseComponent,
  ButtonComponent,
  DropdownComponent,
  ExtraButtonComponent,
  ObsidianSetting,
  SliderComponent,
  TextAreaComponent,
  TextComponent,
  ToggleComponent,
  ValueComponent,
  createObsidianDomGlobals,
  createObsidianFragment,
  createObsidianMoment,
  enhanceEl,
  makeEl,
} from "./obsidian-setting.js";
import {
  Component,
  Events,
  ObsidianMetadataCache,
  ObsidianVault,
  TAbstractFile,
  TFile,
  TFolder,
  debounce,
  normalizePath,
  parseYaml,
  prepareFuzzySearch,
  prepareSimpleSearch,
  stringifyYaml,
} from "./obsidian-vault.js";

/** A settings tab registered by an Obsidian plugin via `this.addSettingTab(tab)`. */
export interface ObsidianSettingTabHandle {
  pluginId: string;
  pluginName: string;
  display(containerEl: HTMLElement): void;
  hide(): void;
}

export interface ObsidianHostHooks {
  /** Called whenever a plugin calls `this.addSettingTab(tab)`. */
  onSettingTab?: (tab: ObsidianSettingTabHandle) => Disposer;
  /** Additional CommonJS modules resolvable via `require(id)` (e.g. `@codemirror/view`). */
  extraModules?: Record<string, unknown>;
}

export interface ObsidianCommand {
  id: string;
  name: string;
  callback?: () => unknown;
  checkCallback?: (checking: boolean) => boolean | void;
  editorCallback?: (editor: unknown, ctx: unknown) => unknown;
  hotkeys?: { modifiers: string[]; key: string }[];
}

export interface ObsidianEnvironment {
  obsidian: Record<string, unknown>;
  app: Record<string, unknown>;
  vault: ObsidianVault;
  metadataCache: ObsidianMetadataCache;
  settingTabs: ObsidianSettingTabHandle[];
  dispose(): void;
}

/**
 * Creates a full Obsidian `app` + `obsidian` module environment backed by
 * WeaveForge's `ModApi`, so unmodified Obsidian community plugins can run.
 */
export function createObsidianEnvironment(
  api: ModApi,
  manifest: ModManifest,
  hooks: ObsidianHostHooks = {},
): ObsidianEnvironment {
  const disposers: Disposer[] = [];
  const track = (d: Disposer) => {
    disposers.push(d);
    return d;
  };

  const vault = new ObsidianVault(api, "WeaveForge");
  const metadataCache = new ObsidianMetadataCache(vault);
  track(() => metadataCache.dispose());
  const settingTabs: ObsidianSettingTabHandle[] = [];
  const routeByPath = new Map<string, string>();
  const pruneRoutes = () => {
    while (routeByPath.size > 100) {
      const oldest = routeByPath.keys().next().value;
      if (oldest === undefined) break;
      routeByPath.delete(oldest);
    }
  };
  const savedRoutes = api.settings.get("obsidian:routes");
  if (savedRoutes && typeof savedRoutes === "object" && !Array.isArray(savedRoutes)) {
    for (const [p, href] of Object.entries(savedRoutes as Record<string, unknown>)) {
      if (typeof href === "string" && href) {
        const norm = normalizePath(p);
        routeByPath.set(norm, href);
        vault.registerFile(norm);
      }
    }
    pruneRoutes();
  }
  const persistRoutes = () => {
    pruneRoutes();
    api.settings.set("obsidian:routes", Object.fromEntries(routeByPath.entries()));
  };
  let activeFile: TFile | null = null;

  class WorkspaceLeaf {
    view: ItemView | null = null;
    async setViewState(_state: unknown): Promise<void> {}
    async openFile(file: TFile): Promise<void> {
      const route = routeByPath.get(file.path);
      if (route) api.ui.navigate(route);
      else api.ui.navigate(`/notes?path=${encodeURIComponent(file.path)}`);
    }
  }

  class Workspace extends Events {
    layoutReady = true;
    containerEl: HTMLElement =
      typeof document !== "undefined" ? makeEl("div", "obsidian-workspace") : ({ ownerDocument: null } as unknown as HTMLElement);
    private readonly leaves: WorkspaceLeaf[] = [];

    onLayoutReady(cb: () => unknown): void {
      queueMicrotask(() => {
        try {
          cb();
        } catch {
          // Ignore plugin callback errors during layout ready.
        }
      });
    }

    getActiveFile(): TFile | null {
      return activeFile ?? vault.getMarkdownFiles()[0] ?? null;
    }

    getActiveViewOfType<T>(_type: new (...args: unknown[]) => T): T | null {
      return null;
    }

    getLeaf(_newLeaf?: boolean | string): WorkspaceLeaf {
      const leaf = new WorkspaceLeaf();
      this.leaves.push(leaf);
      return leaf;
    }

    detachLeaf(leaf: WorkspaceLeaf): void {
      const idx = this.leaves.indexOf(leaf);
      if (idx >= 0) this.leaves.splice(idx, 1);
    }

    getMostRecentLeaf(): WorkspaceLeaf | null {
      return this.leaves[this.leaves.length - 1] ?? null;
    }

    getLeavesOfType(type: string): WorkspaceLeaf[] {
      return this.leaves.filter((l) => l.view?.getViewType() === type);
    }

    iterateAllLeaves(cb: (leaf: WorkspaceLeaf) => unknown): void {
      for (const leaf of this.leaves) cb(leaf);
    }

    async openLinkText(linktext: string, sourcePath = ""): Promise<void> {
      const target = metadataCache.getFirstLinkpathDest(linktext, sourcePath);
      const route = target ? routeByPath.get(target.path) : routeByPath.get(normalizePath(linktext));
      if (route) api.ui.navigate(route);
      else if (target) api.ui.navigate(`/notes?path=${encodeURIComponent(target.path)}`);
      else api.ui.navigate(`/notes?q=${encodeURIComponent(linktext)}`);
    }
  }

  const workspace = new Workspace();

  // Bridge WeaveForge's live file open / save events into Obsidian's Workspace & Vault events.
  track(
    api.events.on("file:opened", (payload) => {
      const info = payload as { path?: unknown; title?: unknown; kind?: unknown; href?: unknown } | null;
      if (!info || typeof info !== "object") return;
      const rawPath =
        typeof info.path === "string" && info.path.trim()
          ? info.path.trim()
          : typeof info.title === "string" && info.title.trim()
            ? `${info.title.trim()}${info.kind === "paper" ? ".pdf" : ".md"}`
            : "";
      if (!rawPath) return;
      const file = vault.registerFile(rawPath);
      if (typeof info.href === "string" && info.href) {
        routeByPath.delete(file.path);
        routeByPath.set(file.path, info.href);
        persistRoutes();
      }
      activeFile = file;
      workspace.trigger("file-open", file);
      workspace.trigger("active-leaf-change", workspace.getMostRecentLeaf());
    }),
  );

  track(
    api.events.on("file:modified", (payload) => {
      const info = payload as { paths?: unknown; path?: unknown } | null;
      const paths = Array.isArray(info?.paths)
        ? info.paths.filter((p): p is string => typeof p === "string")
        : typeof info?.path === "string"
          ? [info.path]
          : [];
      for (const p of paths) {
        const norm = normalizePath(p);
        const lower = norm.toLowerCase();
        if (!norm || lower === ".weaveforge" || lower.startsWith(".weaveforge/")) continue;
        const file = vault.registerFile(norm);
        vault.trigger("modify", file);
      }
    }),
  );

  const app = {
    vault,
    workspace,
    metadataCache,
    keymap: { pushScope() {}, popScope() {} },
    scope: { register() {} },
    plugins: {
      enabledPlugins: new Set<string>(),
      plugins: {} as Record<string, unknown>,
      getPlugin: (_id: string) => null,
    },
    internalPlugins: {
      plugins: {} as Record<string, unknown>,
      getPluginById: (_id: string) => null,
      getEnabledPluginById: (_id: string) => null,
    },
    setting: {
      open() {},
      openTabById(_id: string) {},
    },
    commands: {
      executeCommandById(_id: string) {
        return false;
      },
    },
    fileManager: {
      processFrontMatter: async (file: TFile, fn: (fm: Record<string, unknown>) => void) => {
        const content = await vault.read(file);
        const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
        const fm = match?.[1] ? parseYaml(match[1]) : {};
        fn(fm);
        const body = match ? content.slice(match[0].length) : content;
        await vault.modify(file, `---\n${stringifyYaml(fm)}\n---\n${body}`);
      },
      renameFile: (file: TAbstractFile, newPath: string) => vault.rename(file, newPath),
    },
  };

  class Notice {
    noticeEl: HTMLElement | null = null;
    constructor(message: string | DocumentFragment, _timeout?: number) {
      const text = typeof message === "string" ? message : message.textContent ?? "";
      if (text) api.ui.toast(text);
    }
    setMessage(message: string): this {
      api.ui.toast(message);
      return this;
    }
    hide(): void {}
  }

  class Modal {
    app = app;
    titleEl: HTMLElement;
    contentEl: HTMLElement;
    modalEl: HTMLElement;
    private closeHandle: (() => void) | null = null;

    constructor(_app = app) {
      this.app = _app;
      this.titleEl = typeof document !== "undefined" ? makeEl("div", "obsidian-modal-title") : ({} as HTMLElement);
      this.contentEl = typeof document !== "undefined" ? makeEl("div", "obsidian-modal-content") : ({} as HTMLElement);
      this.modalEl = typeof document !== "undefined" ? makeEl("div", "obsidian-modal") : ({} as HTMLElement);
    }

    open(): void {
      this.closeHandle = api.ui.openModal({
        title: this.titleEl?.textContent || manifest.name,
        mount: (el) => {
          enhanceEl(el);
          this.modalEl = el;
          this.contentEl = makeEl("div", "obsidian-modal-content");
          el.append(this.contentEl);
          this.onOpen();
          return () => this.onClose();
        },
      });
    }

    close(): void {
      this.closeHandle?.();
      this.closeHandle = null;
    }

    onOpen(): void {}
    onClose(): void {}
  }

  abstract class SuggestModal<T> extends Modal {
    abstract getSuggestions(query: string): T[] | Promise<T[]>;
    abstract renderSuggestion(value: T, el: HTMLElement): void;
    abstract onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void;
    setPlaceholder(_placeholder: string): void {}
  }

  abstract class FuzzySuggestModal<T> extends SuggestModal<T> {
    abstract getItems(): T[];
    abstract getItemText(item: T): string;
    abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): void;
    getSuggestions(query: string): T[] {
      const q = query.trim().toLowerCase();
      return this.getItems().filter((i) => !q || this.getItemText(i).toLowerCase().includes(q));
    }
    renderSuggestion(item: T, el: HTMLElement): void {
      el.textContent = this.getItemText(item);
    }
    onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void {
      this.onChooseItem(item, evt);
    }
  }

  class ItemView extends Component {
    app = app;
    leaf: WorkspaceLeaf;
    containerEl: HTMLElement;
    contentEl: HTMLElement;
    constructor(leaf: WorkspaceLeaf) {
      super();
      this.leaf = leaf;
      if (typeof document !== "undefined") {
        this.containerEl = makeEl("div", "obsidian-item-view");
        this.containerEl.append(makeEl("div", "view-header"));
        this.contentEl = makeEl("div", "view-content");
        this.containerEl.append(this.contentEl);
      } else {
        this.containerEl = {} as HTMLElement;
        this.contentEl = {} as HTMLElement;
      }
    }
    getViewType(): string {
      return "unknown";
    }
    getDisplayText(): string {
      return manifest.name;
    }
    async onOpen(): Promise<void> {}
    async onClose(): Promise<void> {}
  }

  class FileView extends ItemView {
    file: TFile | null = null;
    allowNoFile = false;
    async onLoadFile(_file: TFile): Promise<void> {}
    async onUnloadFile(_file: TFile): Promise<void> {}
    canAcceptExtension(_ext: string): boolean {
      return false;
    }
  }

  class EditableFileView extends FileView {}

  class TextFileView extends EditableFileView {
    data = "";
    getViewData(): string {
      return this.data;
    }
    setViewData(data: string, _clear: boolean): void {
      this.data = data;
    }
    clear(): void {
      this.data = "";
    }
  }

  class MarkdownView extends TextFileView {
    override getViewType(): string {
      return "markdown";
    }
  }

  class MarkdownRenderChild extends Component {
    containerEl: HTMLElement;
    constructor(containerEl: HTMLElement) {
      super();
      this.containerEl = containerEl;
    }
  }

  class AbstractInputSuggest<T> {
    app = app;
    textInputEl: HTMLInputElement | HTMLDivElement;
    constructor(_app = app, textInputEl?: HTMLInputElement | HTMLDivElement) {
      this.app = _app;
      this.textInputEl = textInputEl ?? ({} as HTMLInputElement);
    }
    getSuggestions(_query: string): T[] | Promise<T[]> {
      return [];
    }
    renderSuggestion(_value: T, _el: HTMLElement): void {}
    selectSuggestion(_value: T, _evt: MouseEvent | KeyboardEvent): void {}
    close(): void {}
  }

  class PluginSettingTab {
    app = app;
    plugin: Plugin;
    containerEl: HTMLElement;

    constructor(_app: typeof app, plugin: Plugin) {
      this.app = _app;
      this.plugin = plugin;
      this.containerEl = typeof document !== "undefined" ? makeEl("div", "obsidian-settings-tab") : ({} as HTMLElement);
    }

    display(): void {}
    hide(): void {}
  }

  const Setting = ObsidianSetting;

  class Plugin extends Component {
    app = app;
    manifest = manifest;
    private statusBarSeq = 0;

    constructor(_app = app, _manifest = manifest) {
      super();
      this.app = _app;
      this.manifest = _manifest;
    }

    addCommand(command: ObsidianCommand): ObsidianCommand {
      track(
        api.ui.registerCommand({
          id: command.id,
          label: `${manifest.name}: ${command.name}`,
          run: async () => {
            if (command.callback) {
              await command.callback();
              return;
            }
            if (command.checkCallback) {
              if (command.checkCallback(true) !== false) command.checkCallback(false);
            }
          },
        }),
      );
      return command;
    }

    addRibbonIcon(_icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement {
      const id = `ribbon-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      track(
        api.ui.registerToolbarButton({
          id,
          toolbar: "notes",
          label: title,
          run: () => {
            callback({} as MouseEvent);
          },
        }),
      );
      return typeof document !== "undefined" ? makeEl("div", "obsidian-ribbon-icon", title) : ({} as HTMLElement);
    }

    addStatusBarItem(): HTMLElement {
      this.statusBarSeq += 1;
      const itemEl = typeof document !== "undefined" ? makeEl("span", "obsidian-status-bar-item") : ({} as HTMLElement);
      track(
        api.ui.registerStatusBarItem({
          id: `status-${this.statusBarSeq}`,
          align: "right",
          mount: (hostEl) => {
            if (typeof Node !== "undefined" && itemEl instanceof Node) hostEl.append(itemEl);
            return () => {
              if (typeof Node !== "undefined" && itemEl instanceof Node) itemEl.remove();
            };
          },
        }),
      );
      return itemEl;
    }

    addSettingTab(tab: PluginSettingTab): void {
      const handle: ObsidianSettingTabHandle = {
        pluginId: manifest.id,
        pluginName: manifest.name,
        display(containerEl: HTMLElement) {
          tab.containerEl = enhanceEl(containerEl);
          containerEl.replaceChildren();
          tab.display();
        },
        hide() {
          tab.hide();
        },
      };
      settingTabs.push(handle);
      if (hooks.onSettingTab) track(hooks.onSettingTab(handle));
    }

    registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => ItemView): void {
      track(
        api.ui.registerPage({
          id: type,
          label: manifest.name,
          mount: (el) => {
            const leaf = workspace.getLeaf();
            const view = viewCreator(leaf);
            leaf.view = view;
            const host = enhanceEl(el);
            host.replaceChildren();
            host.append(makeEl("div", "view-header"));
            const content = makeEl("div", "view-content");
            host.append(content);
            view.containerEl = host;
            view.contentEl = content;
            void view.load();
            void view.onOpen();
            return () => {
              workspace.detachLeaf(leaf);
              try {
                void Promise.resolve(view.onClose()).catch(() => {});
              } finally {
                view.unload();
              }
            };
          },
        }),
      );
    }

    registerMarkdownCodeBlockProcessor(
      language: string,
      handler: (source: string, el: HTMLElement, ctx: { sourcePath: string }) => unknown,
    ): void {
      track(
        api.markdown.registerCodeBlock({
          language,
          render: (el, source) => {
            enhanceEl(el);
            void handler(source, el, { sourcePath: "" });
          },
        }),
      );
    }

    registerMarkdownPostProcessor(_postProcessor: unknown): void {}

    registerExtensions(extensions: string[], _viewType: string): void {
      for (const ext of extensions) {
        track(
          api.files.registerView({
            extension: ext.startsWith(".") ? ext : `.${ext}`,
            label: `${manifest.name} (.${ext})`,
            mount: (el, ctx) => {
              enhanceEl(el);
              el.textContent = ctx.path;
            },
          }),
        );
      }
    }

    registerEditorExtension(_extension: unknown): void {}

    registerObsidianProtocolHandler(_action: string, _handler: (params: Record<string, string>) => unknown): void {}

    registerHoverLinkSource(_id: string, _info: { display: string; defaultMod?: boolean }): void {}

    registerCliHandler(_command: string, _description: string, _flags: unknown, _handler: unknown): void {}

    async loadData<T = unknown>(): Promise<T | null> {
      const value = api.settings.get("obsidian:data") as T | undefined;
      return value === undefined ? null : value;
    }

    async saveData(data: unknown): Promise<void> {
      api.settings.set("obsidian:data", data);
    }
  }

  const Platform = createObsidianPlatform();
  const customIcons = new Map<string, string>();
  const momentFn = createObsidianMoment();

  const obsidian = {
    apiVersion: "1.7.0",
    requireApiVersion: (_version: string) => true,
    getLanguage: () => "en",
    AbstractInputSuggest,
    BaseComponent,
    ButtonComponent,
    Component,
    DropdownComponent,
    EditableFileView,
    Events,
    ExtraButtonComponent,
    FileView,
    ItemView,
    Keymap: ObsidianKeymap,
    MarkdownRenderChild,
    MarkdownView,
    MarkdownRenderer: ObsidianMarkdownRenderer,
    Menu: ObsidianMenu,
    Modal,
    FuzzySuggestModal,
    SuggestModal,
    Notice,
    Platform,
    Plugin,
    PluginSettingTab,
    Scope: ObsidianScope,
    Setting,
    SliderComponent,
    TAbstractFile,
    TFile,
    TFolder,
    TextAreaComponent,
    TextComponent,
    TextFileView,
    ToggleComponent,
    ValueComponent,
    Vault: ObsidianVault,
    Workspace,
    WorkspaceLeaf,
    MetadataCache: ObsidianMetadataCache,
    moment: momentFn,
    debounce,
    normalizePath,
    parseYaml,
    stringifyYaml,
    prepareSimpleSearch,
    prepareFuzzySearch,
    requestUrl: (
      request: Parameters<typeof obsidianRequestUrl>[0],
    ) => obsidianRequestUrl(request, (url, init) => api.network.fetch(url, init)),
    getLinkpath: (linktext: string) => linktext.split("#")[0]!.split("|")[0]!.trim(),
    parseLinktext: (linktext: string) => {
      const [path = "", subpath = ""] = linktext.split("#");
      return { path, subpath: subpath ? `#${subpath}` : "" };
    },
    stripHeading: (h: string) => h.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim(),
    stripHeadingForLink: (h: string) => h.replace(/[\\/:*?"<>|#[\]^]/g, " ").replace(/\s+/g, " ").trim(),
    addIcon(iconId: string, svgContent: string): void {
      customIcons.set(iconId, svgContent);
    },
    removeIcon(iconId: string): void {
      customIcons.delete(iconId);
    },
    getIcon(iconId: string): SVGSVGElement | null {
      void iconId;
      return null;
    },
    getIconIds(): string[] {
      return [...customIcons.keys()];
    },
    setIcon(parent: HTMLElement, iconId: string): void {
      parent.setAttribute("data-obsidian-icon", iconId);
    },
    setTooltip(el: HTMLElement, tooltip: string): void {
      el.title = tooltip;
    },
    sanitizeHTMLToDom(html: string): DocumentFragment {
      const frag = document.createDocumentFragment();
      const span = document.createElement("span");
      span.textContent = html;
      frag.append(span);
      return frag;
    },
  };

  return {
    obsidian,
    app,
    vault,
    metadataCache,
    settingTabs,
    dispose() {
      for (const d of disposers.splice(0)) {
        try {
          d();
        } catch {
          // Best-effort cleanup.
        }
      }
    },
  };
}

/** True when a JS bundle uses CommonJS `require("obsidian")` syntax. */
export function looksLikeObsidianBundle(code: string): boolean {
  return /\brequire\s*\(\s*["']obsidian["']\s*\)/.test(code);
}

interface ObsidianPluginInstance {
  load(): void | Promise<void>;
  unload(): void;
  onload?(): void | Promise<void>;
}

type ObsidianPluginCtor = new (app: unknown, manifest: ModManifest) => ObsidianPluginInstance;

/**
 * Evaluates a CommonJS Obsidian plugin bundle (`main.js`), injects the
 * `obsidian` compatibility module backed by `api`, and returns a standard
 * `ModModule` (`onload`/`onunload`) for `startMod`.
 */
export function runObsidianPluginBundle(
  code: string,
  api: ModApi,
  manifest: ModManifest,
  hooks: ObsidianHostHooks = {},
): ModModule {
  installObsidianPrototypes();
  const env = createObsidianEnvironment(api, manifest, hooks);
  const cjsModule: { exports: unknown } = { exports: {} };
  const customRequire = (specifier: string): unknown => {
    if (specifier === "obsidian") return env.obsidian;
    if (hooks.extraModules && specifier in hooks.extraModules) return hooks.extraModules[specifier];
    throw new Error(`Obsidian plugin "${manifest.id}" requested unsupported module "${specifier}"`);
  };

  const domGlobals = createObsidianDomGlobals();
  const factory = new Function(
    "require", "module", "exports", "app", "moment", "activeDocument", "activeWindow",
    "createFragment", "createDiv", "createSpan", "createEl", code,
  ) as (...args: unknown[]) => void;
  factory(
    customRequire, cjsModule, cjsModule.exports, env.app, env.obsidian["moment"],
    domGlobals.activeDocument, domGlobals.activeWindow, domGlobals.createFragment,
    domGlobals.createDiv, domGlobals.createSpan, domGlobals.createEl,
  );

  const exported = cjsModule.exports as { default?: unknown } | ObsidianPluginCtor;
  const PluginCtor =
    typeof exported === "function"
      ? exported
      : typeof exported?.default === "function"
        ? (exported.default as ObsidianPluginCtor)
        : null;

  if (!PluginCtor) {
    env.dispose();
    throw new Error(`Obsidian plugin "${manifest.id}" exported no Plugin class`);
  }

  let instance: ObsidianPluginInstance | null = null;
  return {
    async onload(_api, track) {
      track(() => env.dispose());
      if (typeof document !== "undefined" && document.body) enhanceEl(document.body);
      await env.vault.refreshIndex();
      const saved = api.settings.get("obsidian:routes");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        for (const p of Object.keys(saved as Record<string, unknown>)) env.vault.registerFile(p);
      }
      await Promise.all(env.vault.getMarkdownFiles().slice(0, 200).map((f) => env.metadataCache.indexFile(f)));
      instance = new PluginCtor(env.app, manifest);
      track(() => instance?.unload?.());
      await (typeof instance.load === "function" ? instance.load() : instance.onload?.());
    },
    onunload() {
      try {
        instance?.unload();
      } finally {
        env.dispose();
      }
    },
  };
}
