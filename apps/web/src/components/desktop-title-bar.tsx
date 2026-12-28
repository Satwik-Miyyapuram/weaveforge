"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { desktop, type DesktopMenuGroup, type DesktopMenuItem } from "@/lib/desktop/desktop-bridge";
import { openSearchPalette } from "./open-search-palette";
import { readyCore } from "@/lib/rust-core";
import { requestShortcuts } from "@/lib/parts-2";
import { goToRoute, isMacPlatform } from "@/lib/parts";
import { THEME_CHANGE_EVENT } from "@/lib/theme/theme-events";
import { WeaveForgeLogo } from "./weave-forge-logo";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection } from "@/lib/format-error";
import { MenuItemButton } from "./controls";
import { IconButton } from "./button";
import { NavIcon } from "@/app/nav-icon";
import { runEditCommand } from "@/lib/desktop/menu-edit";
import { showToast } from "@/lib/toast/index";

/**
 * The shell's menu shortcuts (Ctrl+,) ask the page through this; see `routeTo`.
 * Same string as `PAGE_COMMAND_EVENT` in apps/shell/src/menu.rs, checked
 * by the shell menu tests.
 */
const MENU_COMMAND_EVENT = "weaveforge:menu-command";

function logCommandFailure(command: string, error: unknown): void {
  logToApp({
    level: "warn",
    source: "title-bar",
    message: "A menu command failed",
    detail: `${command}: ${describeRejection(error)}`,
  });
}

function runCommand(command: string): void {
  if (command === "search") openSearchPalette();
  else if (command === "shortcuts") requestShortcuts();
  else if (command === "choose-workspace") {
    void desktop()
      ?.chooseVaultRoot()
      .catch((error: unknown) => logCommandFailure(command, error));
  } else if (command === "check-updates") {
    void desktop()
      ?.checkUpdate()
      .then(
        (update) =>
          showToast(update ? `WeaveForge ${update.version} is out — see Settings to get it` : "WeaveForge is up to date"),
        (error: unknown) => {
          showToast("Could not check for updates");
          logCommandFailure(command, error);
        },
      );
  } else if (readyCore().isEditCommand(command)) {
    runEditCommand(command, document, navigator.clipboard).catch((error: unknown) =>
      logCommandFailure(command, error),
    );
  }
}

/** Whether `route` is the page open now (`/papers/` is `/papers`). */
function isHere(pathname: string | null, route: string): boolean {
  return (pathname ?? "").replace(/\/+$/, "") === route.replace(/\/+$/, "");
}

/** `rgb(16, 16, 20)` or `color(srgb 0.06 0.06 0.08)` → `#101014`, which is all the shell accepts. */
export function toHex(colour: string): string | null {
  const trimmed = colour.trim();
  const isSrgb = /^color\(\s*srgb(?:\s|$)/i.test(trimmed);
  const isRgb = /^rgba?\(/i.test(trimmed);
  if (!isSrgb && !isRgb) return null;
  const parts = trimmed.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi);
  if (!parts || parts.length < 3) return null;
  return `#${parts
    .slice(0, 3)
    .map((part) => {
      const raw = Number(part);
      const scaled = isSrgb ? raw * 255 : raw;
      return Math.max(0, Math.min(255, Math.round(scaled))).toString(16).padStart(2, "0");
    })
    .join("")}`;
}

/**
 * The desktop window's title bar, on Windows and Linux.
 *
 * The window has no system title bar there, so this draws one: the app's mark,
 * the menu in the app's own style, and empty space the window can be dragged by
 * (`data-tauri-drag-region`; double-click maximises). The Rust shell's window
 * has no frame at all, so the bar also draws minimise, maximise and close, which
 * run the shell's Window entries. Electron's system buttons sit over the
 * right-hand end instead; the bar leaves them room through the `titlebar-area-*`
 * environment variables and asks the shell to tint them to the theme.
 *
 * The menu itself lives in the shell — its shortcuts work with this closed —
 * and this is a picture of it. An entry that only opens a route navigates with
 * the router rather than through the shell, which reloaded the page to get
 * there.
 *
 * Renders nothing in a browser, on macOS, and in a shell that predates it.
 */
export function DesktopTitleBar() {
  const [groups, setGroups] = useState<DesktopMenuGroup[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [active, setActive] = useState<number>(-1);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMacPlatform()), []);
  const barRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hoverOpenedRef = useRef<{ index: number; at: number } | null>(null);
  const router = useRouter();
  const pathname = usePathname();

  // The picture of the menu, fetched again whenever the shell says it changed
  // (a workspace folder chosen, the window maximised).
  useEffect(() => {
    const bridge = desktop();
    if (!bridge?.menuModel) return;
    let live = true;
    const load = () =>
      void bridge
        .menuModel?.()
        .then((model) => {
          if (!live) return;
          setGroups(model);
          // The boot script guessed; the shell has the last word.
          if (model) document.documentElement.setAttribute("data-titlebar", "");
          else document.documentElement.removeAttribute("data-titlebar");
        })
        .catch((error: unknown) =>
          logToApp({
            level: "warn",
            source: "title-bar",
            message: "The window menu could not be loaded",
            detail: describeRejection(error),
          }),
        );
    load();
    const stop = bridge.onMenuChange?.(load);
    return () => {
      live = false;
      stop?.();
    };
  }, []);

  // A shortcut pressed with the menu closed arrives from the shell as an event.
  // Taken here so it moves through the router instead of reloading the page.
  useEffect(() => {
    const onCommand = (event: Event) => {
      const detail = (event as CustomEvent<{ route?: unknown; command?: unknown }>).detail;
      if (typeof detail?.route === "string") {
        event.preventDefault();
        goToRoute(detail.route, (to) => router.push(to));
      } else if (typeof detail?.command === "string") runCommand(detail.command);
    };
    window.addEventListener(MENU_COMMAND_EVENT, onCommand);
    return () => window.removeEventListener(MENU_COMMAND_EVENT, onCommand);
  }, [router]);

  // The system's window buttons, in the bar's own colours.
  useEffect(() => {
    const bridge = desktop();
    if (!groups || !bridge?.setTitleBarColors) return;
    const tint = () => {
      const bar = barRef.current;
      if (!bar) return;
      const style = getComputedStyle(bar);
      const background = toHex(style.backgroundColor);
      const ink = toHex(style.color);
      if (background && ink) bridge.setTitleBarColors?.({ background, ink });
    };
    // After the theme's variables have landed on the root.
    const later = () => requestAnimationFrame(tint);
    later();
    window.addEventListener(THEME_CHANGE_EVENT, later);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, later);
  }, [groups, pathname]);

  const close = useCallback(() => {
    setOpen(null);
    setActive(-1);
  }, []);

  const run = useCallback(
    (item: DesktopMenuItem) => {
      if (item.kind === "separator" || !item.enabled) return;
      close();
      if (item.route) {
        goToRoute(item.route, (to) => router.push(to));
        return;
      }
      if (item.command) {
        runCommand(item.command);
        return;
      }
      void desktop()
        ?.invokeMenuItem?.(item.id)
        .catch((error: unknown) =>
          logToApp({
            level: "warn",
            source: "title-bar",
            message: "A window menu entry failed",
            detail: `${item.id}: ${describeRejection(error)}`,
          }),
        );
    },
    [close, router],
  );

  // Keep the open menu inside the window: slide left at the right edge, scroll when short.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const group = panel?.parentElement;
    if (!panel || !group) return;
    const fit = () => {
      const at = group.getBoundingClientRect();
      const room = window.innerWidth - 8 - at.left - panel.offsetWidth;
      panel.style.left = `${Math.max(8 - at.left, Math.min(0, room))}px`;
      panel.style.maxHeight = `${Math.max(120, window.innerHeight - at.bottom - 8)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open]);

  // Outside click and Esc close; arrows walk the menu the way a system one does.
  useEffect(() => {
    if (open === null || !groups) return;
    const items = groups[open]?.items ?? [];
    const step = (from: number, by: number) => {
      for (let i = 1; i <= items.length; i += 1) {
        const next = (from + by * i + items.length * i) % items.length;
        const item = items[next];
        if (item && item.kind !== "separator" && item.enabled) return next;
      }
      return from;
    };
    const onDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
      else if (event.key === "ArrowDown") setActive((at) => step(at, 1));
      else if (event.key === "ArrowUp") setActive((at) => step(at < 0 ? 0 : at, -1));
      else if (event.key === "ArrowRight") {
        setOpen((at) => ((at ?? 0) + 1) % groups.length);
        setActive(-1);
      } else if (event.key === "ArrowLeft") {
        setOpen((at) => ((at ?? 0) - 1 + groups.length) % groups.length);
        setActive(-1);
      } else if (event.key === "Enter" && active >= 0 && items[active]) run(items[active]);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onBlur = () => close();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [open, active, groups, close, run]);

  // Leaving focus mode brings the bar back under the pointer, and Close sits in
  // the corner where focus mode's own exit was: a second click on that exit,
  // made because full screen took a moment to end, must not close the app. The
  // window buttons wait a moment after the bar comes back.
  const shownAt = useRef(0);
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const root = document.documentElement;
    const hidden = () => FOCUS_ATTRS.some((name) => root.hasAttribute(name));
    let was = hidden();
    const observer = new MutationObserver(() => {
      const now = hidden();
      if (was && !now) shownAt.current = Date.now();
      was = now;
    });
    observer.observe(root, { attributes: true, attributeFilter: FOCUS_ATTRS });
    return () => observer.disconnect();
  }, []);

  // Alt on its own opens the first menu, as it does in a Windows app.
  useEffect(() => {
    if (!groups) return;
    let alone = false;
    const onDown = (event: KeyboardEvent) => {
      alone = event.key === "Alt" && !event.repeat;
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.key !== "Alt" || !alone) return;
      alone = false;
      event.preventDefault();
      setActive(-1);
      setOpen((at) => (at === null ? 0 : null));
    };
    const onOther = () => {
      alone = false;
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("pointerdown", onOther);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("pointerdown", onOther);
    };
  }, [groups]);

  if (!groups) return null;
  const windowButtons = windowButtonItems(groups);

  return (
    <div
      ref={barRef}
      className="title-bar"
      data-tauri-drag-region=""
      // Pressing a menu must not take focus from the page: Cut, Copy and Paste
      // act on whatever is focused, and that has to still be the editor.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="title-bar-mark" aria-hidden="true">
        <WeaveForgeLogo />
      </span>
      <nav className="title-bar-menus" aria-label="Application menu" role="menubar">
        {groups.map((group, index) => (
          <div key={group.label} className="title-bar-group">
            <MenuItemButton
              aria-haspopup="menu"
              aria-expanded={open === index}
              onClick={() => {
                setActive(-1);
                setOpen((at) => {
                  const h = hoverOpenedRef.current;
                  hoverOpenedRef.current = null;
                  if (at === index && h && h.index === index && Date.now() - h.at < 300) return index;
                  return at === index ? null : index;
                });
              }}
              onPointerEnter={() => {
                if (open !== null && open !== index) {
                  hoverOpenedRef.current = { index, at: Date.now() };
                  setActive(-1);
                  setOpen(index);
                }
              }}
            >
              {group.label}
            </MenuItemButton>
            {open === index ? (
              <div ref={panelRef} className="popover-panel title-bar-menu" role="menu" aria-label={group.label}>
                <ul className="card-menu-list">
                  {group.items.map((item, at) =>
                    item.kind === "separator" ? (
                      <li key={item.id} role="separator" className="title-bar-sep" />
                    ) : (
                      <li key={item.id}>
                        <MenuItemButton kind={item.kind === "check" ? "checkbox" : "item"} checked={item.checked === true}
                          disabled={!item.enabled}
                          aria-current={item.route && isHere(pathname, item.route) ? "page" : undefined}
                          data-highlighted={at === active || undefined}
                          onPointerEnter={() => setActive(at)}
                          onClick={() => run(item)}
                        >
                          <span className="title-bar-item-label">{item.label}</span>
                          {item.accelerator ? <kbd className="title-bar-kbd">{item.accelerator}</kbd> : null}
                        </MenuItemButton>
                      </li>
                    ),
                  )}
                </ul>
              </div>
            ) : null}
          </div>
        ))}
      </nav>
      <div className="title-bar-drag" data-tauri-drag-region="">
        <div className="title-bar-search">
          <MenuItemButton onClick={() => openSearchPalette()} aria-label="Search or jump to">
            <NavIcon name="search" />
            <span>Search or jump to…</span>
            <kbd className="title-bar-kbd">{mac ? "⌘K" : "Ctrl+K"}</kbd>
          </MenuItemButton>
        </div>
      </div>
      {windowButtons ? (
        <div className="title-bar-window" role="group" aria-label="Window">
          {windowButtons.map((item) => (
            <IconButton
              key={item.id}
              label={windowButtonLabel(item)}
              onClick={() => {
                if (Date.now() - shownAt.current >= RETURN_GUARD_MS) run(item);
              }}
            >
              <WindowGlyph item={item} />
            </IconButton>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The root attributes of the page's focus modes; each hides this bar (title-bar.css). */
const FOCUS_ATTRS = ["data-workspace-focus", "data-reader-focus", "data-ink-focus"];

/** How long the window buttons ignore clicks after the bar comes back from focus mode. */
const RETURN_GUARD_MS = 800;

/** The ids the Rust shell gives its Window entries, in button order. */
const WINDOW_BUTTON_IDS = ["window:minimize", "window:maximize", "window:close"] as const;

/**
 * The Window entries the bar draws as buttons, or `null` when the shell lacks
 * them: Electron draws its own over the bar.
 */
function windowButtonItems(groups: DesktopMenuGroup[]): DesktopMenuItem[] | null {
  const all = groups.flatMap((group) => group.items);
  const found = WINDOW_BUTTON_IDS.map((id) => all.find((item) => item.id === id));
  return found.every((item): item is DesktopMenuItem => item !== undefined) ? found : null;
}

function windowButtonLabel(item: DesktopMenuItem): string {
  if (item.id === "window:close") return "Close";
  return item.label;
}

function WindowGlyph({ item }: { item: DesktopMenuItem }) {
  const path =
    item.id === "window:minimize"
      ? "M0 5h10"
      : item.id === "window:close"
        ? "M0 0l10 10M10 0L0 10"
        : item.label === "Restore"
          ? "M0.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2"
          : "M0.5 0.5h9v9h-9z";
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1">
      <path d={path} />
    </svg>
  );
}
