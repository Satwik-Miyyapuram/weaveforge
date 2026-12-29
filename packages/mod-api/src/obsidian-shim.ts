import type { Disposer, ModApi } from "./api.js";
import type { ModManifest } from "./manifest.js";
import type { ModModule } from "./loader.js";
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

function makeEl(tag: string, cls?: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  enhanceEl(el);
  return el;
}

/**
 * Adds Obsidian's ubiquitous `HTMLElement` helper methods (`empty`, `createEl`,
 * `createDiv`, `createSpan`, `addClass`, `removeClass`, `toggleClass`, `setText`)
 * onto a container element without mutating global `HTMLElement.prototype`.
 */
function enhanceEl<T extends HTMLElement>(el: T): T {
  const target = el as unknown as Record<string, unknown>;
  if (typeof target["empty"] !== "function") {
    target["empty"] = () => {
      el.replaceChildren();
    };
  }
  if (typeof target["setText"] !== "function") {
    target["setText"] = (text: string) => {
      el.textContent = text;
    };
  }
  if (typeof target["addClass"] !== "function") {
    target["addClass"] = (...classes: string[]) => el.classList.add(...classes.filter(Boolean));
  }
  if (typeof target["removeClass"] !== "function") {
    target["removeClass"] = (...classes: string[]) => el.classList.remove(...classes.filter(Boolean));
  }
  if (typeof target["toggleClass"] !== "function") {
    target["toggleClass"] = (cls: string, force?: boolean) => el.classList.toggle(cls, force);
  }
  if (typeof target["createEl"] !== "function") {
    target["createEl"] = (tag: string, opts?: string | { cls?: string | string[]; text?: string; attr?: Record<string, string> }) => {
      const child = document.createElement(tag);
      if (typeof opts === "string") child.className = opts;
      else if (opts) {
        if (opts.cls) child.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
        if (opts.text !== undefined) child.textContent = opts.text;
        if (opts.attr) {
          for (const [k, v] of Object.entries(opts.attr)) child.setAttribute(k, v);
        }
      }
      el.append(child);
      return enhanceEl(child);
    };
  }
  if (typeof target["createDiv"] !== "function") {
    target["createDiv"] = (opts?: string | { cls?: string | string[]; text?: string }) =>
      (target["createEl"] as (t: string, o?: unknown) => HTMLElement)("div", opts);
  }
  if (typeof target["createSpan"] !== "function") {
    target["createSpan"] = (opts?: string | { cls?: string | string[]; text?: string }) =>
      (target["createEl"] as (t: string, o?: unknown) => HTMLElement)("span", opts);
  }
  return el;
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
  const settingTabs: ObsidianSettingTabHandle[] = [];

  class WorkspaceLeaf {
    view: ItemView | null = null;
    async setViewState(_state: unknown): Promise<void> {}
    async openFile(file: TFile): Promise<void> {
      api.ui.navigate(`/notes?path=${encodeURIComponent(file.path)}`);
    }
  }

  class Workspace extends Events {
    layoutReady = true;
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
      return vault.getMarkdownFiles()[0] ?? null;
    }

    getActiveViewOfType<T>(_type: new (...args: unknown[]) => T): T | null {
      return null;
    }

    getLeaf(_newLeaf?: boolean | string): WorkspaceLeaf {
      const leaf = new WorkspaceLeaf();
      this.leaves.push(leaf);
      return leaf;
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
      if (target) api.ui.navigate(`/notes?path=${encodeURIComponent(target.path)}`);
      else api.ui.navigate(`/notes?q=${encodeURIComponent(linktext)}`);
    }
  }

  const workspace = new Workspace();

  const app = {
    vault,
    workspace,
    metadataCache,
    keymap: {},
    scope: {},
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
    constructor(leaf: WorkspaceLeaf) {
      super();
      this.leaf = leaf;
      this.containerEl = typeof document !== "undefined" ? makeEl("div", "obsidian-item-view") : ({} as HTMLElement);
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

  class MarkdownView extends ItemView {
    file: TFile | null = null;
    override getViewType(): string {
      return "markdown";
    }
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

  class Setting {
    settingEl: HTMLElement;
    infoEl: HTMLElement;
    nameEl: HTMLElement;
    descEl: HTMLElement;
    controlEl: HTMLElement;

    constructor(containerEl: HTMLElement) {
      this.settingEl = makeEl("div", "obsidian-setting-item");
      this.settingEl.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid var(--line, #333);";
      this.infoEl = makeEl("div", "obsidian-setting-info");
      this.nameEl = makeEl("div", "obsidian-setting-name");
      this.nameEl.style.fontWeight = "600";
      this.descEl = makeEl("div", "obsidian-setting-desc muted");
      this.descEl.style.fontSize = "0.85em";
      this.controlEl = makeEl("div", "obsidian-setting-control");
      this.controlEl.style.cssText = "display:flex;align-items:center;gap:8px;flex:none;";
      this.infoEl.append(this.nameEl, this.descEl);
      this.settingEl.append(this.infoEl, this.controlEl);
      containerEl.append(this.settingEl);
    }

    setName(name: string | DocumentFragment): this {
      if (typeof name === "string") this.nameEl.textContent = name;
      else this.nameEl.replaceChildren(name);
      return this;
    }

    setDesc(desc: string | DocumentFragment): this {
      if (typeof desc === "string") this.descEl.textContent = desc;
      else this.descEl.replaceChildren(desc);
      return this;
    }

    setHeading(): this {
      this.nameEl.style.fontSize = "1.05em";
      return this;
    }

    setClass(cls: string): this {
      this.settingEl.classList.add(cls);
      return this;
    }

    setTooltip(tooltip: string): this {
      this.settingEl.title = tooltip;
      return this;
    }

    addText(cb: (component: { inputEl: HTMLInputElement; setValue: (v: string) => unknown; setPlaceholder: (p: string) => unknown; onChange: (fn: (v: string) => unknown) => unknown }) => unknown): this {
      const inputEl = document.createElement("input");
      inputEl.type = "text";
      const comp = {
        inputEl,
        setValue(v: string) {
          inputEl.value = v;
          return comp;
        },
        setPlaceholder(p: string) {
          inputEl.placeholder = p;
          return comp;
        },
        onChange(fn: (v: string) => unknown) {
          inputEl.addEventListener("input", () => fn(inputEl.value));
          return comp;
        },
      };
      this.controlEl.append(inputEl);
      cb(comp);
      return this;
    }

    addTextArea(cb: (component: { inputEl: HTMLTextAreaElement; setValue: (v: string) => unknown; setPlaceholder: (p: string) => unknown; onChange: (fn: (v: string) => unknown) => unknown }) => unknown): this {
      const inputEl = document.createElement("textarea");
      const comp = {
        inputEl,
        setValue(v: string) {
          inputEl.value = v;
          return comp;
        },
        setPlaceholder(p: string) {
          inputEl.placeholder = p;
          return comp;
        },
        onChange(fn: (v: string) => unknown) {
          inputEl.addEventListener("input", () => fn(inputEl.value));
          return comp;
        },
      };
      this.controlEl.append(inputEl);
      cb(comp);
      return this;
    }

    addToggle(cb: (component: { toggleEl: HTMLInputElement; setValue: (v: boolean) => unknown; onChange: (fn: (v: boolean) => unknown) => unknown }) => unknown): this {
      const toggleEl = document.createElement("input");
      toggleEl.type = "checkbox";
      toggleEl.className = "wf-check";
      const comp = {
        toggleEl,
        setValue(v: boolean) {
          toggleEl.checked = v;
          return comp;
        },
        onChange(fn: (v: boolean) => unknown) {
          toggleEl.addEventListener("change", () => fn(toggleEl.checked));
          return comp;
        },
      };
      this.controlEl.append(toggleEl);
      cb(comp);
      return this;
    }

    addDropdown(cb: (component: { selectEl: HTMLSelectElement; addOption: (v: string, label: string) => unknown; addOptions: (opts: Record<string, string>) => unknown; setValue: (v: string) => unknown; onChange: (fn: (v: string) => unknown) => unknown }) => unknown): this {
      const selectEl = document.createElement("select");
      const comp = {
        selectEl,
        addOption(v: string, label: string) {
          const opt = document.createElement("option");
          opt.value = v;
          opt.textContent = label;
          selectEl.append(opt);
          return comp;
        },
        addOptions(opts: Record<string, string>) {
          for (const [k, v] of Object.entries(opts)) comp.addOption(k, v);
          return comp;
        },
        setValue(v: string) {
          selectEl.value = v;
          return comp;
        },
        onChange(fn: (v: string) => unknown) {
          selectEl.addEventListener("change", () => fn(selectEl.value));
          return comp;
        },
      };
      this.controlEl.append(selectEl);
      cb(comp);
      return this;
    }

    addButton(cb: (component: { buttonEl: HTMLButtonElement; setButtonText: (t: string) => unknown; setCta: () => unknown; setWarning: () => unknown; setDisabled: (d: boolean) => unknown; onClick: (fn: (evt: MouseEvent) => unknown) => unknown }) => unknown): this {
      const buttonEl = document.createElement("button");
      buttonEl.type = "button";
      buttonEl.className = "wf-btn wf-sm";
      const comp = {
        buttonEl,
        setButtonText(t: string) {
          buttonEl.textContent = t;
          return comp;
        },
        setCta() {
          buttonEl.classList.add("wf-primary");
          return comp;
        },
        setWarning() {
          buttonEl.classList.add("wf-danger");
          return comp;
        },
        setDisabled(d: boolean) {
          buttonEl.disabled = d;
          return comp;
        },
        onClick(fn: (evt: MouseEvent) => unknown) {
          buttonEl.addEventListener("click", (evt) => fn(evt));
          return comp;
        },
      };
      this.controlEl.append(buttonEl);
      cb(comp);
      return this;
    }

    addExtraButton(cb: (component: { extraSettingsEl: HTMLButtonElement; setIcon: (i: string) => unknown; setTooltip: (t: string) => unknown; onClick: (fn: () => unknown) => unknown }) => unknown): this {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "wf-btn wf-ghost wf-sm";
      const comp = {
        extraSettingsEl: el,
        setIcon(i: string) {
          el.textContent = i;
          return comp;
        },
        setTooltip(t: string) {
          el.title = t;
          return comp;
        },
        onClick(fn: () => unknown) {
          el.addEventListener("click", () => fn());
          return comp;
        },
      };
      this.controlEl.append(el);
      cb(comp);
      return this;
    }

    addSlider(cb: (component: { sliderEl: HTMLInputElement; setLimits: (min: number, max: number, step: number | "any") => unknown; setValue: (v: number) => unknown; setDynamicTooltip: () => unknown; onChange: (fn: (v: number) => unknown) => unknown }) => unknown): this {
      const sliderEl = document.createElement("input");
      sliderEl.type = "range";
      const comp = {
        sliderEl,
        setLimits(min: number, max: number, step: number | "any") {
          sliderEl.min = String(min);
          sliderEl.max = String(max);
          sliderEl.step = String(step);
          return comp;
        },
        setValue(v: number) {
          sliderEl.value = String(v);
          return comp;
        },
        setDynamicTooltip() {
          return comp;
        },
        onChange(fn: (v: number) => unknown) {
          sliderEl.addEventListener("input", () => fn(Number(sliderEl.value)));
          return comp;
        },
      };
      this.controlEl.append(sliderEl);
      cb(comp);
      return this;
    }

    clear(): this {
      this.controlEl.replaceChildren();
      return this;
    }
  }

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
            view.containerEl = enhanceEl(el);
            void view.onOpen();
            return () => {
              void view.onClose();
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

    async loadData<T = unknown>(): Promise<T | null> {
      const value = api.settings.get("obsidian:data") as T | undefined;
      return value === undefined ? null : value;
    }

    async saveData(data: unknown): Promise<void> {
      api.settings.set("obsidian:data", data);
    }
  }

  class Menu {
    private readonly items: { title: string; cb?: () => void }[] = [];
    addItem(cb: (item: { setTitle: (t: string) => unknown; setIcon: (i: string) => unknown; onClick: (fn: () => void) => unknown }) => unknown): this {
      const entry: { title: string; cb?: () => void } = { title: "" };
      const builder = {
        setTitle(t: string) {
          entry.title = t;
          return builder;
        },
        setIcon() {
          return builder;
        },
        onClick(fn: () => void) {
          entry.cb = fn;
          return builder;
        },
      };
      cb(builder);
      this.items.push(entry);
      return this;
    }
    addSeparator(): this {
      return this;
    }
    showAtMouseEvent(): void {}
    showAtPosition(): void {}
  }

  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const Platform = {
    isDesktop: !/Android|iPhone|iPad/i.test(ua),
    isDesktopApp: !/Android|iPhone|iPad/i.test(ua),
    isMobile: /Android|iPhone|iPad/i.test(ua),
    isMobileApp: /Android|iPhone|iPad/i.test(ua),
    isWin: /Windows/i.test(ua),
    isMacOS: /Macintosh|Mac OS/i.test(ua),
    isLinux: /Linux/i.test(ua) && !/Android/i.test(ua),
    isIosApp: /iPhone|iPad/i.test(ua),
    isAndroidApp: /Android/i.test(ua),
    isSafari: /Safari/i.test(ua) && !/Chrome/i.test(ua),
  };

  async function requestUrl(
    request: string | { url: string; method?: string; headers?: Record<string, string>; body?: string },
  ) {
    const url = typeof request === "string" ? request : request.url;
    const init = typeof request === "string" ? undefined : { method: request.method, headers: request.headers, body: request.body };
    const res = await fetch(url, init);
    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = JSON.parse(text);
    } catch {
      // Non-JSON response body.
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k] = v;
    });
    return { status: res.status, headers, text, json, arrayBuffer: new TextEncoder().encode(text).buffer };
  }

  const MarkdownRenderer = {
    async render(_app: unknown, markdown: string, el: HTMLElement): Promise<void> {
      el.textContent = markdown;
    },
    async renderMarkdown(markdown: string, el: HTMLElement): Promise<void> {
      el.textContent = markdown;
    },
  };

  const obsidian = {
    apiVersion: "1.7.0",
    Component,
    Events,
    ItemView,
    MarkdownView,
    MarkdownRenderer,
    Menu,
    Modal,
    FuzzySuggestModal,
    SuggestModal,
    Notice,
    Platform,
    Plugin,
    PluginSettingTab,
    Setting,
    TAbstractFile,
    TFile,
    TFolder,
    Vault: ObsidianVault,
    Workspace,
    WorkspaceLeaf,
    MetadataCache: ObsidianMetadataCache,
    debounce,
    normalizePath,
    parseYaml,
    stringifyYaml,
    prepareSimpleSearch,
    prepareFuzzySearch,
    requestUrl,
    setIcon(parent: HTMLElement, iconId: string): void {
      parent.setAttribute("data-obsidian-icon", iconId);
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
  const env = createObsidianEnvironment(api, manifest, hooks);
  const cjsModule: { exports: unknown } = { exports: {} };
  const customRequire = (specifier: string): unknown => {
    if (specifier === "obsidian") return env.obsidian;
    if (hooks.extraModules && specifier in hooks.extraModules) return hooks.extraModules[specifier];
    throw new Error(`Obsidian plugin "${manifest.id}" requested unsupported module "${specifier}"`);
  };

  const factory = new Function("require", "module", "exports", "app", code) as (
    req: (id: string) => unknown,
    mod: { exports: unknown },
    exp: unknown,
    app: unknown,
  ) => void;
  factory(customRequire, cjsModule, cjsModule.exports, env.app);

  const exported = cjsModule.exports as { default?: unknown } | (new (app: unknown, manifest: ModManifest) => { load(): void; unload(): void; onload?(): void | Promise<void> });
  const PluginCtor =
    typeof exported === "function"
      ? exported
      : typeof (exported as { default?: unknown })?.default === "function"
        ? ((exported as { default: new (app: unknown, manifest: ModManifest) => { load(): void; unload(): void; onload?(): void | Promise<void> } }).default)
        : null;

  if (!PluginCtor) {
    env.dispose();
    throw new Error(`Obsidian plugin "${manifest.id}" exported no Plugin class`);
  }

  let instance: { load(): void; unload(): void; onload?(): void | Promise<void> } | null = null;
  return {
    async onload(_api, track) {
      track(() => env.dispose());
      await env.vault.refreshIndex();
      // Pre-index markdown metadata for fast `metadataCache.getFileCache` access.
      await Promise.all(env.vault.getMarkdownFiles().slice(0, 200).map((f) => env.metadataCache.indexFile(f)));
      instance = new PluginCtor(env.app, manifest);
      await instance.onload?.();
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
