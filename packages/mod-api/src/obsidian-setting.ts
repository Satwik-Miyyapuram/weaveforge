/**
 * Adds Obsidian's ubiquitous `HTMLElement` helper methods (`empty`, `createEl`,
 * `createDiv`, `createSpan`, `addClass`, `removeClass`, `toggleClass`, `setText`)
 * onto a container element without mutating global `HTMLElement.prototype`.
 */
export function enhanceEl<T extends HTMLElement>(el: T): T {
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
  if (typeof target["hide"] !== "function") {
    target["hide"] = () => {
      el.style.display = "none";
    };
  }
  if (typeof target["show"] !== "function") {
    target["show"] = () => {
      el.style.display = "";
    };
  }
  if (typeof target["isShown"] !== "function") {
    target["isShown"] = () => el.style.display !== "none";
  }
  if (typeof target["hasClass"] !== "function") {
    target["hasClass"] = (cls: string) => el.classList.contains(cls);
  }
  if (typeof target["setAttr"] !== "function") {
    target["setAttr"] = (name: string, value: string | number | boolean | null) => {
      if (value === null || value === false) el.removeAttribute(name);
      else el.setAttribute(name, String(value));
    };
  }
  if (typeof target["setAttrs"] !== "function") {
    target["setAttrs"] = (attrs: Record<string, string | number | boolean | null>) => {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === false) el.removeAttribute(k);
        else el.setAttribute(k, String(v));
      }
    };
  }
  if (typeof target["setCssProps"] !== "function") {
    target["setCssProps"] = (props: Record<string, string>) => {
      for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v);
    };
  }
  if (typeof target["setCssStyles"] !== "function") {
    target["setCssStyles"] = (styles: Partial<CSSStyleDeclaration>) => {
      Object.assign(el.style, styles);
    };
  }
  if (typeof target["appendText"] !== "function") {
    target["appendText"] = (text: string) => {
      el.append(document.createTextNode(text));
    };
  }
  if (typeof target["setChildrenInPlace"] !== "function") {
    target["setChildrenInPlace"] = (children: Node[]) => {
      el.replaceChildren(...children);
    };
  }
  if (typeof target["setChildren"] !== "function") {
    target["setChildren"] = (children: Node[]) => {
      el.replaceChildren(...children);
    };
  }
  if (typeof target["detach"] !== "function") {
    target["detach"] = () => {
      el.remove();
    };
  }
  if (typeof target["onClickEvent"] !== "function") {
    target["onClickEvent"] = (cb: (evt: MouseEvent) => unknown) => {
      el.addEventListener("click", (evt) => cb(evt as MouseEvent));
    };
  }
  if (typeof target["find"] !== "function") {
    target["find"] = (selector: string) => {
      const hit = el.querySelector<HTMLElement>(selector);
      return hit ? enhanceEl(hit) : null;
    };
  }
  if (typeof target["findAll"] !== "function") {
    target["findAll"] = (selector: string) =>
      [...el.querySelectorAll<HTMLElement>(selector)].map((n) => enhanceEl(n));
  }
  if (typeof target["createEl"] !== "function") {
    target["createEl"] = (
      tag: string,
      opts?: string | { cls?: string | string[]; text?: string; attr?: Record<string, string> },
    ) => {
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

export function makeEl(tag: string, cls?: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return enhanceEl(el);
}

/** Obsidian-compatible `createFragment(callback?)` helper. */
export function createObsidianFragment(cb?: (frag: DocumentFragment) => void): DocumentFragment {
  const frag = document.createDocumentFragment();
  const target = frag as unknown as Record<string, unknown>;
  target["createEl"] = (tag: string, opts?: string | { cls?: string | string[]; text?: string }) => {
    const child = makeEl(tag, typeof opts === "string" ? opts : undefined);
    if (opts && typeof opts === "object") {
      if (opts.cls) child.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
      if (opts.text !== undefined) child.textContent = opts.text;
    }
    frag.append(child);
    return child;
  };
  target["createDiv"] = (opts?: string | { cls?: string | string[]; text?: string }) =>
    (target["createEl"] as (t: string, o?: unknown) => HTMLElement)("div", opts);
  target["createSpan"] = (opts?: string | { cls?: string | string[]; text?: string }) =>
    (target["createEl"] as (t: string, o?: unknown) => HTMLElement)("span", opts);
  target["appendText"] = (text: string) => {
    frag.append(typeof document.createTextNode === "function" ? document.createTextNode(text) : text);
  };
  if (cb) cb(frag);
  return frag;
}

/** Obsidian-compatible fluent `Setting` row builder. */
export class ObsidianSetting {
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

  addText(
    cb: (component: {
      inputEl: HTMLInputElement;
      setValue: (v: string) => unknown;
      setPlaceholder: (p: string) => unknown;
      onChange: (fn: (v: string) => unknown) => unknown;
    }) => unknown,
  ): this {
    const inputEl = enhanceEl(document.createElement("input"));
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

  addTextArea(
    cb: (component: {
      inputEl: HTMLTextAreaElement;
      setValue: (v: string) => unknown;
      setPlaceholder: (p: string) => unknown;
      onChange: (fn: (v: string) => unknown) => unknown;
    }) => unknown,
  ): this {
    const inputEl = enhanceEl(document.createElement("textarea"));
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

  addToggle(
    cb: (component: {
      toggleEl: HTMLInputElement;
      setValue: (v: boolean) => unknown;
      onChange: (fn: (v: boolean) => unknown) => unknown;
    }) => unknown,
  ): this {
    const toggleEl = enhanceEl(document.createElement("input"));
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

  addDropdown(
    cb: (component: {
      selectEl: HTMLSelectElement;
      addOption: (v: string, label: string) => unknown;
      addOptions: (opts: Record<string, string>) => unknown;
      setValue: (v: string) => unknown;
      onChange: (fn: (v: string) => unknown) => unknown;
    }) => unknown,
  ): this {
    const selectEl = enhanceEl(document.createElement("select"));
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

  addButton(
    cb: (component: {
      buttonEl: HTMLButtonElement;
      setButtonText: (t: string) => unknown;
      setCta: () => unknown;
      setWarning: () => unknown;
      setDisabled: (d: boolean) => unknown;
      onClick: (fn: (evt: MouseEvent) => unknown) => unknown;
    }) => unknown,
  ): this {
    const buttonEl = enhanceEl(document.createElement("button"));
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

  addExtraButton(
    cb: (component: {
      extraSettingsEl: HTMLButtonElement;
      setIcon: (i: string) => unknown;
      setTooltip: (t: string) => unknown;
      onClick: (fn: () => unknown) => unknown;
    }) => unknown,
  ): this {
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

  addSlider(
    cb: (component: {
      sliderEl: HTMLInputElement;
      setLimits: (min: number, max: number, step: number | "any") => unknown;
      setValue: (v: number) => unknown;
      setDynamicTooltip: () => unknown;
      onChange: (fn: (v: number) => unknown) => unknown;
    }) => unknown,
  ): this {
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

export class BaseComponent {
  disabled = false;
  setDisabled(disabled: boolean): this {
    this.disabled = disabled;
    return this;
  }
}

export class ValueComponent<T> extends BaseComponent {
  value!: T;
  getValue(): T {
    return this.value;
  }
  setValue(v: T): this {
    this.value = v;
    return this;
  }
}

export class ButtonComponent extends BaseComponent {
  buttonEl: HTMLButtonElement;
  constructor(containerEl: HTMLElement) {
    super();
    this.buttonEl = document.createElement("button");
    containerEl?.append(this.buttonEl);
  }
  override setDisabled(disabled: boolean): this {
    super.setDisabled(disabled);
    this.buttonEl.disabled = disabled;
    return this;
  }
  setButtonText(t: string): this {
    this.buttonEl.textContent = t;
    return this;
  }
  setIcon(_i: string): this {
    return this;
  }
  setTooltip(t: string): this {
    this.buttonEl.title = t;
    return this;
  }
  setCta(): this {
    return this;
  }
  setWarning(): this {
    return this;
  }
  onClick(cb: (evt: MouseEvent) => unknown): this {
    this.buttonEl.addEventListener("click", (e) => cb(e));
    return this;
  }
}

export class ExtraButtonComponent extends ButtonComponent {
  extraSettingsEl: HTMLButtonElement;
  constructor(containerEl: HTMLElement) {
    super(containerEl);
    this.extraSettingsEl = this.buttonEl;
  }
}

export class TextComponent extends ValueComponent<string> {
  inputEl: HTMLInputElement;
  constructor(containerEl: HTMLElement) {
    super();
    this.inputEl = document.createElement("input");
    containerEl?.append(this.inputEl);
  }
  override getValue(): string {
    return this.inputEl.value;
  }
  override setValue(v: string): this {
    super.setValue(v);
    this.inputEl.value = v;
    return this;
  }
  override setDisabled(disabled: boolean): this {
    super.setDisabled(disabled);
    this.inputEl.disabled = disabled;
    return this;
  }
  setPlaceholder(p: string): this {
    this.inputEl.placeholder = p;
    return this;
  }
  onChange(cb: (v: string) => unknown): this {
    this.inputEl.addEventListener("input", () => cb(this.inputEl.value));
    return this;
  }
}

export class TextAreaComponent extends ValueComponent<string> {
  inputEl: HTMLTextAreaElement;
  constructor(containerEl: HTMLElement) {
    super();
    this.inputEl = document.createElement("textarea");
    containerEl?.append(this.inputEl);
  }
  override getValue(): string {
    return this.inputEl.value;
  }
  override setValue(v: string): this {
    super.setValue(v);
    this.inputEl.value = v;
    return this;
  }
  override setDisabled(disabled: boolean): this {
    super.setDisabled(disabled);
    this.inputEl.disabled = disabled;
    return this;
  }
  setPlaceholder(p: string): this {
    this.inputEl.placeholder = p;
    return this;
  }
  onChange(cb: (v: string) => unknown): this {
    this.inputEl.addEventListener("input", () => cb(this.inputEl.value));
    return this;
  }
}

export class ToggleComponent extends ValueComponent<boolean> {
  toggleEl: HTMLInputElement;
  constructor(containerEl: HTMLElement) {
    super();
    this.toggleEl = document.createElement("input");
    this.toggleEl.type = "checkbox";
    containerEl?.append(this.toggleEl);
  }
  override getValue(): boolean {
    return this.toggleEl.checked;
  }
  override setValue(v: boolean): this {
    super.setValue(v);
    this.toggleEl.checked = v;
    return this;
  }
  override setDisabled(disabled: boolean): this {
    super.setDisabled(disabled);
    this.toggleEl.disabled = disabled;
    return this;
  }
  onChange(cb: (v: boolean) => unknown): this {
    this.toggleEl.addEventListener("change", () => cb(this.toggleEl.checked));
    return this;
  }
}

export class DropdownComponent extends ValueComponent<string> {
  selectEl: HTMLSelectElement;
  constructor(containerEl: HTMLElement) {
    super();
    this.selectEl = document.createElement("select");
    containerEl?.append(this.selectEl);
  }
  override getValue(): string {
    return this.selectEl.value;
  }
  override setValue(v: string): this {
    super.setValue(v);
    this.selectEl.value = v;
    return this;
  }
  override setDisabled(disabled: boolean): this {
    super.setDisabled(disabled);
    this.selectEl.disabled = disabled;
    return this;
  }
  addOption(v: string, label: string): this {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    this.selectEl.append(o);
    return this;
  }
  addOptions(opts: Record<string, string>): this {
    for (const [k, v] of Object.entries(opts)) this.addOption(k, v);
    return this;
  }
  onChange(cb: (v: string) => unknown): this {
    this.selectEl.addEventListener("change", () => cb(this.selectEl.value));
    return this;
  }
}

export class SliderComponent extends ValueComponent<number> {
  sliderEl: HTMLInputElement;
  constructor(containerEl: HTMLElement) {
    super();
    this.sliderEl = document.createElement("input");
    this.sliderEl.type = "range";
    containerEl?.append(this.sliderEl);
  }
  override getValue(): number {
    return Number(this.sliderEl.value);
  }
  override setValue(v: number): this {
    super.setValue(v);
    this.sliderEl.value = String(v);
    return this;
  }
  override setDisabled(disabled: boolean): this {
    super.setDisabled(disabled);
    this.sliderEl.disabled = disabled;
    return this;
  }
  setLimits(min: number, max: number, step: number | "any"): this {
    this.sliderEl.min = String(min);
    this.sliderEl.max = String(max);
    this.sliderEl.step = String(step);
    return this;
  }
  setDynamicTooltip(): this {
    return this;
  }
  onChange(cb: (v: number) => unknown): this {
    this.sliderEl.addEventListener("input", () => cb(Number(this.sliderEl.value)));
    return this;
  }
}

export function createObsidianMoment() {
  const momentFn = Object.assign(
    (input?: string | number | Date) => {
      const date = input instanceof Date ? input : input !== undefined ? new Date(input) : new Date();
      const apiObj = {
        format: (fmt = "YYYY-MM-DD") =>
          fmt
            .replace("YYYY", String(date.getFullYear()))
            .replace("MM", String(date.getMonth() + 1).padStart(2, "0"))
            .replace("DD", String(date.getDate()).padStart(2, "0"))
            .replace("HH", String(date.getHours()).padStart(2, "0"))
            .replace("mm", String(date.getMinutes()).padStart(2, "0"))
            .replace("ss", String(date.getSeconds()).padStart(2, "0")),
        unix: () => Math.floor(date.getTime() / 1000),
        valueOf: () => date.getTime(),
        toDate: () => date,
        toISOString: () => date.toISOString(),
        isValid: () => !Number.isNaN(date.getTime()),
        locale: () => "en",
        startOf: () => apiObj,
        endOf: () => apiObj,
        add: () => apiObj,
        subtract: () => apiObj,
        clone: () => momentFn(new Date(date.getTime())),
      };
      return apiObj;
    },
    {
      locale: () => "en",
      utc: (input?: string | number | Date) => momentFn(input),
      unix: (sec: number) => momentFn(sec * 1000),
    },
  );
  return momentFn;
}

/** Obsidian global DOM helpers injected into CommonJS plugin bundles. */
export function createObsidianDomGlobals() {
  const applyOpts = (el: HTMLElement, opts?: string | { cls?: string | string[]; text?: string }) => {
    if (opts && typeof opts === "object") {
      if (opts.cls) el.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
      if (opts.text !== undefined) el.textContent = opts.text;
    }
    return el;
  };
  const createDiv = (opts?: string | { cls?: string | string[]; text?: string }) =>
    applyOpts(makeEl("div", typeof opts === "string" ? opts : undefined), opts);
  const createSpan = (opts?: string | { cls?: string | string[]; text?: string }) =>
    applyOpts(makeEl("span", typeof opts === "string" ? opts : undefined), opts);
  const createEl = (tag: string, opts?: string | { cls?: string | string[]; text?: string }) =>
    applyOpts(makeEl(tag, typeof opts === "string" ? opts : undefined), opts);
  const activeDocument: Document | undefined =
    typeof document === "undefined"
      ? undefined
      : new Proxy(document, {
          get(target, prop) {
            if (prop === "createDocumentFragment") return () => createObsidianFragment();
            if (prop === "createElement") {
              return (tag: string, options?: ElementCreationOptions) => enhanceEl(target.createElement(tag, options));
            }
            const val = Reflect.get(target, prop, target);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
  return {
    activeDocument,
    activeWindow: typeof window !== "undefined" ? window : undefined,
    createFragment: createObsidianFragment,
    createDiv,
    createSpan,
    createEl,
  };
}
