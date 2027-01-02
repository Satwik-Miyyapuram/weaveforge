"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { desktop, type DesktopMenuGroup, type DesktopMenuItem } from "@/lib/desktop/desktop-bridge";
import { openSearchPalette } from "./open-search-palette";
import { readyCore } from "@/lib/rust-core";
import { requestShortcuts } from "@/lib/parts-2";
import { goToRoute } from "@/lib/parts";
import { THEME_CHANGE_EVENT } from "@/lib/theme/theme-events";
import { logToApp } from "@/lib/error-report/app-log";
import { describeRejection } from "@/lib/format-error";
import { IconButton } from "./button";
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
 * Chromeless desktop window overlay on Windows and Linux.
 *
 * Instead of reserving a full-width 36px menu bar at the top of the viewport,
 * this keeps `--titlebar-h: 0px` and draws only a thin top-edge drag strip
 * (`data-tauri-drag-region`) plus the compact top-right minimize, maximize/restore,
 * and close caption buttons. All shell shortcuts and menu commands remain active
 * through `MENU_COMMAND_EVENT` and the `Ctrl+K` command palette.
 *
 * Renders nothing in a browser, on macOS, and in a shell that predates it.
 */
export function DesktopTitleBar() {
  const [groups, setGroups] = useState<DesktopMenuGroup[] | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const pathname = usePathname();

  // Keep the window state (Maximize vs Restore) in sync with the shell.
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

  // A shortcut pressed arrives from the shell as an event; route in-app without reloading.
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

  // Tint system caption buttons (Electron) to match the active theme.
  useEffect(() => {
    const bridge = desktop();
    if (!groups || !bridge?.setTitleBarColors) return;
    const tint = () => {
      const style = getComputedStyle(document.documentElement);
      const background = toHex(style.backgroundColor || getComputedStyle(document.body).backgroundColor);
      const ink = toHex(style.color || getComputedStyle(document.body).color);
      if (background && ink) bridge.setTitleBarColors?.({ background, ink });
    };
    let rafId = 0;
    const later = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        tint();
      });
    };
    later();
    window.addEventListener(THEME_CHANGE_EVENT, later);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, later);
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    };
  }, [groups]);

  const run = useCallback(
    (item: DesktopMenuItem) => {
      if (item.kind === "separator" || !item.enabled) return;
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
    [router],
  );

  // Leaving focus mode brings the caption buttons back under the pointer, and
  // Close sits in the corner where focus mode's own exit was: ignore clicks for
  // a brief guard window so a double-click on exit cannot close the app.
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

  if (!groups) return null;
  const windowButtons = windowButtonItems(groups);

  return (
    <div ref={barRef} className="title-bar">
      <div className="title-bar-drag" data-tauri-drag-region="" aria-hidden="true" />
      {windowButtons ? (
        <div
          className="title-bar-window"
          role="group"
          aria-label="Window"
          onMouseDown={(event) => event.preventDefault()}
        >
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

/** The root attributes of the page's focus modes; each hides this overlay (title-bar.css). */
const FOCUS_ATTRS = ["data-workspace-focus", "data-reader-focus", "data-ink-focus"];

/** How long the window buttons ignore clicks after returning from focus mode. */
const RETURN_GUARD_MS = 800;

/** The ids the Rust shell gives its Window entries, in button order. */
const WINDOW_BUTTON_IDS = ["window:minimize", "window:maximize", "window:close"] as const;

/**
 * The Window entries the overlay draws as buttons, or `null` when the shell lacks
 * them (Electron draws its own caption buttons).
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
