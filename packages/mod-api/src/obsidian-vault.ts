import type { ModApi } from "./api.js";

export interface EventRef {
  name: string;
  callback: (...args: unknown[]) => unknown;
  ctx?: unknown;
  _source?: Events;
}

/** Obsidian-compatible event emitter. */
export class Events {
  private readonly handlers = new Map<string, Set<EventRef>>();

  on(name: string, callback: (...args: unknown[]) => unknown, ctx?: unknown): EventRef {
    const ref: EventRef = { name, callback, ctx, _source: this };
    let bucket = this.handlers.get(name);
    if (!bucket) {
      bucket = new Set();
      this.handlers.set(name, bucket);
    }
    bucket.add(ref);
    return ref;
  }

  off(name: string, callback: (...args: unknown[]) => unknown): void {
    const bucket = this.handlers.get(name);
    if (!bucket) return;
    for (const ref of bucket) {
      if (ref.callback === callback) bucket.delete(ref);
    }
  }

  offref(ref: EventRef): void {
    this.handlers.get(ref.name)?.delete(ref);
  }

  trigger(name: string, ...data: unknown[]): void {
    const bucket = this.handlers.get(name);
    if (!bucket) return;
    for (const ref of [...bucket]) {
      try {
        ref.callback.apply(ref.ctx, data);
      } catch {
        // One listener error must not block subsequent listeners.
      }
    }
  }

  tryTrigger(evt: EventRef, args: unknown[]): void {
    evt.callback.apply(evt.ctx, args);
  }
}

/** Obsidian-compatible lifecycle container with automatic resource cleanup. */
export class Component {
  private _loaded = false;
  private readonly _children = new Set<Component>();
  private readonly _cleanups: (() => void)[] = [];

  load(): void | Promise<void> {
    if (this._loaded) return;
    this._loaded = true;
    return this.onload();
  }

  onload(): void | Promise<void> {}

  unload(): void {
    if (!this._loaded) return;
    this._loaded = false;
    try {
      this.onunload();
    } finally {
      for (const child of [...this._children]) {
        child.unload();
      }
      this._children.clear();
      for (const cleanup of this._cleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // Continue cleaning up remaining resources.
        }
      }
    }
  }

  onunload(): void {}

  addChild<T extends Component>(component: T): T {
    this._children.add(component);
    if (this._loaded) component.load();
    return component;
  }

  removeChild<T extends Component>(component: T): T {
    if (this._children.delete(component)) component.unload();
    return component;
  }

  register(cb: () => unknown): void {
    this._cleanups.push(() => {
      cb();
    });
  }

  registerEvent(eventRef: EventRef & { _source?: Events }): void {
    this.register(() => {
      eventRef._source?.offref(eventRef);
    });
  }

  registerDomEvent<K extends keyof HTMLElementEventMap>(
    el: EventTarget,
    type: K | string,
    callback: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void {
    el.addEventListener(type, callback, options);
    this.register(() => el.removeEventListener(type, callback, options));
  }

  registerInterval(id: number): number {
    this.register(() => clearInterval(id));
    return id;
  }
}

/** Normalize a vault-relative path the way Obsidian's `normalizePath` does. */
export function normalizePath(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 0 ? parts.join("/") : "/";
}

export class TAbstractFile {
  vault: ObsidianVault;
  path: string;
  name: string;
  parent: TFolder | null = null;

  constructor(vault: ObsidianVault, path: string) {
    this.vault = vault;
    this.path = normalizePath(path);
    const slash = this.path.lastIndexOf("/");
    this.name = slash === -1 ? this.path : this.path.slice(slash + 1);
  }
}

export class TFile extends TAbstractFile {
  basename: string;
  extension: string;
  stat: { ctime: number; mtime: number; size: number };

  constructor(vault: ObsidianVault, path: string, size = 0, mtime = Date.now()) {
    super(vault, path);
    const dot = this.name.lastIndexOf(".");
    this.basename = dot > 0 ? this.name.slice(0, dot) : this.name;
    this.extension = dot > 0 ? this.name.slice(dot + 1).toLowerCase() : "";
    this.stat = { ctime: mtime, mtime, size };
  }
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];

  isRoot(): boolean {
    return this.path === "/" || this.path === "";
  }
}

/** Lightweight Obsidian `Vault` adapter over WeaveForge's `api.files`. */
export class ObsidianVault extends Events {
  private readonly api: ModApi;
  private readonly fileCache = new Map<string, TFile>();
  private readonly name: string;

  readonly adapter: {
    getName: () => string;
    exists: (path: string) => Promise<boolean>;
    read: (path: string) => Promise<string>;
    write: (path: string, data: string) => Promise<void>;
    append: (path: string, data: string) => Promise<void>;
    list: (path: string) => Promise<{ files: string[]; folders: string[] }>;
    mkdir: (path: string) => Promise<void>;
    remove: (path: string) => Promise<void>;
    rename: (oldPath: string, newPath: string) => Promise<void>;
  };

  constructor(api: ModApi, vaultName = "WeaveForge") {
    super();
    this.api = api;
    this.name = vaultName;
    this.adapter = {
      getName: () => this.name,
      exists: async (p) => (await this.api.workspace.stat(normalizePath(p))) !== null,
      read: async (p) => {
        const text = await this.api.workspace.readText(normalizePath(p));
        if (text === null) throw new Error(`File not found: ${p}`);
        return text;
      },
      write: async (p, data) => {
        await this.api.workspace.writeText(normalizePath(p), data);
      },
      append: async (p, data) => {
        const norm = normalizePath(p);
        const existing = (await this.api.workspace.readText(norm)) ?? "";
        await this.api.workspace.writeText(norm, existing + data);
      },
      list: async (p) => {
        const dir = p === "/" || p === "" ? undefined : normalizePath(p);
        const entries = await this.api.workspace.list(dir);
        const files: string[] = [];
        const folders: string[] = [];
        for (const entry of entries) {
          const norm = normalizePath(entry.path);
          if (entry.isDir) folders.push(norm);
          else files.push(norm);
        }
        return { files, folders };
      },
      mkdir: async () => {},
      remove: async (p) => {
        await this.api.workspace.remove(normalizePath(p));
      },
      rename: async (oldPath, newPath) => {
        await this.api.workspace.rename(normalizePath(oldPath), normalizePath(newPath));
      },
    };
  }

  getName(): string {
    return this.name;
  }

  getConfig(_key: string): unknown {
    return undefined;
  }

  /** Preload file index from WeaveForge's workspace so sync getters work immediately. */
  async refreshIndex(): Promise<void> {
    const MAX_INDEXED_FILES = 10_000;
    const INDEX_CONCURRENCY = 8;
    const SKIP_DIRS = new Set([".weaveforge", ".git"]);
    try {
      const rootEntries = await this.api.workspace.list();
      const nextCache = new Map<string, TFile>();
      const pendingDirs: string[] = [];
      const visitedDirs = new Set<string>();

      const collect = (entries: readonly { name: string; path: string; isDir: boolean }[]) => {
        for (const entry of entries) {
          const norm = normalizePath(entry.path);
          if (!norm || norm === "/") continue;
          const segName = (entry.name || norm.split("/").pop() || "").toLowerCase();
          if (entry.isDir) {
            if (SKIP_DIRS.has(segName) || visitedDirs.has(norm)) continue;
            visitedDirs.add(norm);
            pendingDirs.push(norm);
          } else {
            if (nextCache.size >= MAX_INDEXED_FILES) continue;
            if (norm.toLowerCase().split("/").some((s) => SKIP_DIRS.has(s))) continue;
            nextCache.set(norm, new TFile(this, norm));
          }
        }
      };

      collect(rootEntries);

      while (pendingDirs.length > 0 && nextCache.size < MAX_INDEXED_FILES) {
        const batch = pendingDirs.splice(0, INDEX_CONCURRENCY);
        const results = await Promise.all(
          batch.map((dir) => this.api.workspace.list(dir).catch(() => [])),
        );
        for (const entries of results) {
          collect(entries);
          if (nextCache.size >= MAX_INDEXED_FILES) break;
        }
      }

      this.fileCache.clear();
      for (const [k, v] of nextCache) this.fileCache.set(k, v);
    } catch {
      // Workspace may not be open yet or read permission omitted.
    }
  }

  /** Ensure `path` is present in the sync file cache and return its `TFile`. */
  registerFile(path: string): TFile {
    const norm = normalizePath(path);
    const existing = this.fileCache.get(norm);
    if (existing) return existing;
    const file = new TFile(this, norm);
    this.fileCache.set(norm, file);
    return file;
  }

  getAbstractFileByPath(path: string): TAbstractFile | null {
    const norm = normalizePath(path);
    const exact = this.fileCache.get(norm);
    if (exact) return exact;
    // Match by normalized basename/slug for virtual title paths (e.g. "My Note.md" -> "notes/my-note.note.md").
    const stem = norm.split("/").pop()?.replace(/\.(md|pdf)$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-") ?? "";
    if (stem) {
      for (const file of this.fileCache.values()) {
        const fStem = file.basename.replace(/\.note$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
        if (fStem === stem) return file;
      }
    }
    return null;
  }

  getFileByPath(path: string): TFile | null {
    const hit = this.getAbstractFileByPath(path);
    return hit instanceof TFile ? hit : null;
  }

  getFolderByPath(path: string): TFolder | null {
    const norm = normalizePath(path);
    const folder = new TFolder(this, norm);
    const prefix = norm === "/" ? "" : `${norm}/`;
    for (const file of this.fileCache.values()) {
      if (!prefix || file.path.startsWith(prefix)) folder.children.push(file);
    }
    return folder.children.length > 0 || norm === "/" ? folder : null;
  }

  getFiles(): TFile[] {
    return [...this.fileCache.values()];
  }

  getMarkdownFiles(): TFile[] {
    return this.getFiles().filter((f) => f.extension === "md");
  }

  async read(file: TFile): Promise<string> {
    const content = await this.api.workspace.readText(file.path);
    if (content === null) throw new Error(`File not found: ${file.path}`);
    return content;
  }

  async cachedRead(file: TFile): Promise<string> {
    return this.read(file);
  }

  async create(path: string, data: string): Promise<TFile> {
    const norm = normalizePath(path);
    await this.api.workspace.writeText(norm, data);
    const file = new TFile(this, norm, data.length);
    this.fileCache.set(norm, file);
    this.trigger("create", file);
    return file;
  }

  async modify(file: TFile, data: string): Promise<void> {
    await this.api.workspace.writeText(file.path, data);
    file.stat.mtime = Date.now();
    file.stat.size = data.length;
    this.trigger("modify", file);
  }

  async append(file: TFile, data: string): Promise<void> {
    const existing = (await this.api.workspace.readText(file.path)) ?? "";
    await this.modify(file, existing + data);
  }

  async process(file: TFile, fn: (data: string) => string): Promise<string> {
    const current = await this.read(file);
    const next = fn(current);
    if (next !== current) await this.modify(file, next);
    return next;
  }

  async delete(file: TAbstractFile): Promise<void> {
    await this.api.workspace.remove(file.path);
    this.fileCache.delete(file.path);
    this.trigger("delete", file);
  }

  async rename(file: TAbstractFile, newPath: string): Promise<void> {
    const oldPath = file.path;
    const norm = normalizePath(newPath);
    await this.api.workspace.rename(oldPath, norm);
    this.fileCache.delete(oldPath);
    const next = new TFile(this, norm, file instanceof TFile ? file.stat.size : 0);
    file.path = next.path;
    file.name = next.name;
    if (file instanceof TFile) {
      file.basename = next.basename;
      file.extension = next.extension;
      this.fileCache.set(norm, file);
    }
    this.trigger("rename", file, oldPath);
  }

  async createFolder(_path: string): Promise<TFolder> {
    return new TFolder(this, _path);
  }
}

export interface CachedMetadata {
  frontmatter?: Record<string, unknown>;
  tags?: { tag: string }[];
  links?: { link: string; original: string }[];
  headings?: { heading: string; level: number }[];
}

/** Minimal YAML frontmatter parser (key: value + simple string lists). */
export function parseYaml(yaml: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const lines = yaml.split(/\r?\n/);
  let currentListKey: string | null = null;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (currentListKey && trimmed.startsWith("- ")) {
      const list = out[currentListKey] as unknown[];
      list.push(parseScalar(trimmed.slice(2).trim()));
      continue;
    }
    currentListKey = null;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const rest = trimmed.slice(colon + 1).trim();
    if (rest === "") {
      out[key] = [];
      currentListKey = key;
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      out[key] = rest
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(parseScalar);
    } else {
      out[key] = parseScalar(rest);
    }
  }
  return out;
}

function parseScalar(raw: string): unknown {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

function formatYamlScalar(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  if (typeof v === "string") {
    if (
      v.length > 0 &&
      (/^\s|\s$/.test(v) ||
        /[\r\n\t#"'\\[\]{}]/.test(v) ||
        /:(?:\s|$)/.test(v) ||
        /^[&*!|>%@`?,-]/.test(v) ||
        /^(?:true|false|null|~|yes|no|on|off)$/i.test(v) ||
        /^-?\d+(?:\.\d+)?$/.test(v))
    ) {
      return JSON.stringify(v);
    }
    return v;
  }
  return JSON.stringify(v);
}

export function stringifyYaml(obj: Record<string, unknown>): string {
  return Object.entries(obj)
    .map(([k, v]) => {
      if (Array.isArray(v)) {
        return `${k}:\n${v.map((item) => `  - ${formatYamlScalar(item)}`).join("\n")}`;
      }
      return `${k}: ${formatYamlScalar(v)}`;
    })
    .join("\n");
}

function parseMarkdownMetadata(markdown: string): CachedMetadata {
  const meta: CachedMetadata = {};
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (fm?.[1]) meta.frontmatter = parseYaml(fm[1]);
  const tags: { tag: string }[] = [];
  for (const m of markdown.matchAll(/(?:^|\s)(#[A-Za-z0-9/_-]+)/g)) {
    if (m[1]) tags.push({ tag: m[1] });
  }
  if (tags.length > 0) meta.tags = tags;
  const links: { link: string; original: string }[] = [];
  for (const m of markdown.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
    if (m[1]) links.push({ link: m[1].trim(), original: m[0] });
  }
  if (links.length > 0) meta.links = links;
  const headings: { heading: string; level: number }[] = [];
  for (const m of markdown.matchAll(/^(#{1,6})\s+(.+)$/gm)) {
    if (m[1] && m[2]) headings.push({ level: m[1].length, heading: m[2].trim() });
  }
  if (headings.length > 0) meta.headings = headings;
  return meta;
}

/** Obsidian-compatible `MetadataCache` populated lazily from vault markdown files. */
export class ObsidianMetadataCache extends Events {
  private readonly cache = new Map<string, CachedMetadata>();
  private readonly vaultRefs: EventRef[] = [];

  constructor(private readonly vault: ObsidianVault) {
    super();
    this.vaultRefs.push(
      vault.on("delete", (file) => {
        if (file && typeof (file as TAbstractFile).path === "string") {
          this.cache.delete(normalizePath((file as TAbstractFile).path));
        }
      }),
      vault.on("rename", (file, oldPath) => {
        if (typeof oldPath !== "string") return;
        const oldNorm = normalizePath(oldPath);
        const prev = this.cache.get(oldNorm);
        this.cache.delete(oldNorm);
        if (prev && file && typeof (file as TAbstractFile).path === "string") {
          this.cache.set(normalizePath((file as TAbstractFile).path), prev);
        }
      }),
      vault.on("modify", (file) => {
        if (file && typeof (file as TAbstractFile).path === "string") {
          this.cache.delete(normalizePath((file as TAbstractFile).path));
        }
      }),
    );
  }

  dispose(): void {
    for (const ref of this.vaultRefs.splice(0)) {
      this.vault.offref(ref);
    }
    this.cache.clear();
  }

  async indexFile(file: TFile): Promise<CachedMetadata | null> {
    if (file.extension !== "md") return null;
    try {
      const content = await this.vault.read(file);
      const parsed = parseMarkdownMetadata(content);
      this.cache.set(file.path, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  getFileCache(file: TFile): CachedMetadata | null {
    return this.cache.get(file.path) ?? null;
  }

  getCache(path: string): CachedMetadata | null {
    return this.cache.get(normalizePath(path)) ?? null;
  }

  getFirstLinkpathDest(linkpath: string, _sourcePath = ""): TFile | null {
    const clean = linkpath.replace(/\.md$/i, "").toLowerCase();
    for (const file of this.vault.getMarkdownFiles()) {
      if (file.basename.toLowerCase() === clean || file.path.toLowerCase() === `${clean}.md`) {
        return file;
      }
    }
    return null;
  }
}

export function debounce<T extends (...args: unknown[]) => unknown>(
  cb: T,
  timeout = 0,
  resetTimer = false,
): T & { cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const wrapped = ((...args: unknown[]) => {
    if (timer !== null) {
      if (!resetTimer) return;
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      cb(...args);
    }, timeout);
  }) as T & { cancel(): void };
  wrapped.cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

export function prepareSimpleSearch(query: string): (text: string) => { score: number; matches: [number, number][] } | null {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (text: string) => {
    const lower = text.toLowerCase();
    const matches: [number, number][] = [];
    for (const t of terms) {
      const idx = lower.indexOf(t);
      if (idx === -1) return null;
      matches.push([idx, idx + t.length]);
    }
    return { score: matches.length, matches };
  };
}

export const prepareFuzzySearch = prepareSimpleSearch;
