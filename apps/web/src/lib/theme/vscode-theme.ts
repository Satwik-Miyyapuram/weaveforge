/**
 * Converts a VS Code color-theme `.json` (including JSONC comments & trailing
 * commas) into a WeaveForge `config.json` string, which is then validated by
 * Rust's `parseThemeConfig` trust boundary.
 *
 * Returns `null` when the input does not look like a VS Code theme so normal
 * WeaveForge `config.json` files pass straight to `parseThemeConfig` untouched.
 */

const VSCODE_MAX_BYTES = 512 * 1024;
export const THEME_UPLOAD_MAX_BYTES = VSCODE_MAX_BYTES;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Strip `//` and `/* ... *\/` comments plus trailing commas outside strings (JSONC). */
export function stripJsonc(raw: string): string {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i++;
      if (i < raw.length) out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function pickHex(colors: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = colors[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (HEX.test(trimmed)) return trimmed;
    }
  }
  return undefined;
}

/** Relative luminance (0..1) of a #rgb / #rrggbb / #rrggbbaa hex color. */
function hexLuminance(hex: string): number | null {
  const raw = hex.slice(1);
  let r: number, g: number, b: number;
  if (raw.length === 3 || raw.length === 4) {
    r = parseInt(raw[0]! + raw[0]!, 16);
    g = parseInt(raw[1]! + raw[1]!, 16);
    b = parseInt(raw[2]! + raw[2]!, 16);
  } else if (raw.length === 6 || raw.length === 8) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  } else {
    return null;
  }
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function isVsCodeThemeObject(obj: Record<string, unknown>): boolean {
  if ("tokenColors" in obj || "semanticTokenColors" in obj) return true;
  if (typeof obj.type === "string" && /^(dark|light|hc|hcDark|hcLight)$/i.test(obj.type)) return true;
  if (obj.colors && typeof obj.colors === "object" && !Array.isArray(obj.colors)) {
    return Object.keys(obj.colors as Record<string, unknown>).some((k) => k.includes("."));
  }
  return false;
}

/**
 * If `text` is a VS Code color theme `.json`, converts it into a WeaveForge
 * `config.json` JSON string. Otherwise returns `null`.
 */
export function convertVsCodeTheme(text: string, fileName?: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(text));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (!isVsCodeThemeObject(obj)) return null;

  const rawColors =
    obj.colors && typeof obj.colors === "object" && !Array.isArray(obj.colors)
      ? (obj.colors as Record<string, unknown>)
      : {};

  const bg = pickHex(rawColors, ["editor.background", "workbench.background"]);
  const surface = pickHex(rawColors, ["sideBar.background", "editorGroupHeader.tabsBackground", "panel.background"]) ?? bg;
  const surface2 = pickHex(rawColors, ["input.background", "tab.inactiveBackground", "activityBar.background"]) ?? surface;
  const elev = pickHex(rawColors, ["editorWidget.background", "menu.background", "dropdown.background", "quickInput.background"]) ?? surface2;
  const border = pickHex(rawColors, ["panel.border", "sideBar.border", "editorGroup.border", "input.border", "contrastBorder"]);
  const borderStrong = pickHex(rawColors, ["contrastBorder", "focusBorder", "widget.border"]) ?? border;
  const textCol = pickHex(rawColors, ["editor.foreground", "foreground", "sideBar.foreground"]);
  const muted = pickHex(rawColors, ["descriptionForeground", "tab.inactiveForeground", "editorLineNumber.foreground", "sideBarTitle.foreground"]);
  const faint = pickHex(rawColors, ["editorLineNumber.foreground", "input.placeholderForeground", "disabledForeground"]);
  const accent = pickHex(rawColors, ["button.background", "textLink.foreground", "focusBorder", "activityBarBadge.background", "badge.background"]);
  const accentFg = pickHex(rawColors, ["button.foreground", "activityBarBadge.foreground", "badge.foreground"]);
  const accentSoft = pickHex(rawColors, ["list.activeSelectionBackground", "editor.selectionBackground", "list.hoverBackground"]);

  const sInfo = pickHex(rawColors, ["editorInfo.foreground", "notificationsInfoIcon.foreground", "terminal.ansiBlue", "terminal.ansiCyan"]);
  const sGood = pickHex(rawColors, ["gitDecoration.addedResourceForeground", "testing.iconPassed", "terminal.ansiGreen"]);
  const sWarn = pickHex(rawColors, ["editorWarning.foreground", "gitDecoration.modifiedResourceForeground", "terminal.ansiYellow"]);
  const sDanger = pickHex(rawColors, ["editorError.foreground", "errorForeground", "gitDecoration.deletedResourceForeground", "terminal.ansiRed"]);

  // Determine light vs dark mode from explicit `type` or background luminance.
  let mode: "light" | "dark" = "dark";
  if (typeof obj.type === "string") {
    mode = /light/i.test(obj.type) ? "light" : "dark";
  } else if (bg) {
    const lum = hexLuminance(bg);
    if (lum !== null && lum > 0.45) mode = "light";
  }

  const isHc = typeof obj.type === "string" && /^hc/i.test(obj.type);
  const baseName =
    (typeof obj.name === "string" && obj.name.trim()) ||
    (fileName ? fileName.replace(/\.json$/i, "").replace(/[-_]+/g, " ").trim() : "") ||
    "VS Code theme";
  const name = baseName.slice(0, 60);

  const colors: Record<string, string> = {};
  const set = (k: string, v: string | undefined) => {
    if (v) colors[k] = v;
  };
  set("bg", bg);
  set("surface", surface);
  set("surface2", surface2);
  set("elev", elev);
  set("border", border);
  set("border-strong", borderStrong);
  set("text", textCol);
  set("muted", muted);
  set("faint", faint);
  set("accent", accent);
  set("accent-fg", accentFg);
  set("accent-soft", accentSoft);
  set("s-info", sInfo);
  set("s-good", sGood);
  set("s-warn", sWarn);
  set("s-danger", sDanger);

  return JSON.stringify({
    version: 1,
    name,
    mode,
    surfaces: isHc ? "bordered" : "borderless",
    colors,
  });
}
