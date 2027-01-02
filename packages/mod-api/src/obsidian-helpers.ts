/**
 * Stateless Obsidian helper classes and utilities extracted from `obsidian-shim.ts`
 * (`Menu`, `Platform`, `requestUrl`, `MarkdownRenderer`).
 */

export class ObsidianMenu {
  private readonly items: { title: string; cb?: () => void }[] = [];

  addItem(
    cb: (item: {
      setTitle: (t: string) => unknown;
      setIcon: (i: string) => unknown;
      onClick: (fn: () => void) => unknown;
    }) => unknown,
  ): this {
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

export function createObsidianPlatform() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return {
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
}

export async function obsidianRequestUrl(
  request: string | { url: string; method?: string; headers?: Record<string, string>; body?: string },
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
) {
  const url = typeof request === "string" ? request : request.url;
  const init =
    typeof request === "string"
      ? undefined
      : { method: request.method, headers: request.headers, body: request.body };
  const res = await fetchFn(url, init);
  const arrayBuffer = await res.arrayBuffer();
  const text = new TextDecoder().decode(arrayBuffer);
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
  return { status: res.status, headers, text, json, arrayBuffer };
}

export class ObsidianScope {
  register(_modifiers: string[], _key: string | null, _func: () => unknown) {
    return {};
  }
  unregister(_key: unknown): void {}
}

export const ObsidianKeymap = {
  isModEvent: (evt?: { metaKey?: boolean; ctrlKey?: boolean; button?: number }) =>
    Boolean(evt?.metaKey || evt?.ctrlKey || evt?.button === 1),
  isModifier: (
    evt?: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean },
    mod?: string,
  ) => {
    if (!evt) return false;
    if (mod === "Mod") return Boolean(evt.metaKey || evt.ctrlKey);
    if (mod === "Ctrl") return Boolean(evt.ctrlKey);
    if (mod === "Meta") return Boolean(evt.metaKey);
    if (mod === "Alt") return Boolean(evt.altKey);
    if (mod === "Shift") return Boolean(evt.shiftKey);
    return false;
  },
};

export const ObsidianMarkdownRenderer = {
  async render(_app: unknown, markdown: string, el: HTMLElement): Promise<void> {
    el.textContent = markdown;
  },
  async renderMarkdown(markdown: string, el: HTMLElement): Promise<void> {
    el.textContent = markdown;
  },
};

let prototypesInstalled = false;

/**
 * Installs Obsidian's non-enumerable `Array.prototype` and `String.prototype`
 * helpers (`contains`, `first`, `last`, `remove`, `unique`) lazily when an
 * Obsidian plugin bundle loads.
 */
export function installObsidianPrototypes(): void {
  if (prototypesInstalled) return;
  prototypesInstalled = true;
  const def = (proto: object, key: string, value: unknown) => {
    if (!(key in proto)) {
      Object.defineProperty(proto, key, { value, configurable: true, writable: true });
    }
  };
  def(Array.prototype, "contains", function <T>(this: T[], target: T) {
    return this.includes(target);
  });
  def(Array.prototype, "first", function <T>(this: T[]) {
    return this[0];
  });
  def(Array.prototype, "last", function <T>(this: T[]) {
    return this[this.length - 1];
  });
  def(Array.prototype, "remove", function <T>(this: T[], target: T) {
    const idx = this.indexOf(target);
    if (idx >= 0) this.splice(idx, 1);
  });
  def(Array.prototype, "unique", function <T>(this: T[]) {
    return [...new Set(this)];
  });
  def(String.prototype, "contains", function (this: string, target: string) {
    return this.includes(target);
  });
}
