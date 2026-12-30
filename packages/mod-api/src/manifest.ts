/** Where a mod may run. */
export const MOD_PLATFORMS = ["desktop", "web", "phone"] as const;
export type ModPlatform = (typeof MOD_PLATFORMS)[number];

/** Fixed permissions; `network:<host>` is the one open-ended form. */
export const MOD_PERMISSIONS = [
  "workspace:read",
  "workspace:write",
  "files:read",
  "files:write",
  "ui:theme",
  "clipboard",
  "ai",
] as const;
export type ModPermission = (typeof MOD_PERMISSIONS)[number] | `network:${string}`;

/** Plain-English explanation of a permission for Settings → Mods and mods.weaveforge.org. */
export interface PermissionDescription {
  id: ModPermission;
  label: string;
  summary: string;
  risk: "low" | "medium" | "high";
}

/** Whether a mod uses native WeaveForge ESM format or Obsidian CJS plugin format. */
export type ModFormat = "weaveforge" | "obsidian";

/** `<workspace>/.weaveforge/mods/<id>/manifest.json`. */
export interface ModManifest {
  id: string;
  name: string;
  version: string;
  minAppVersion: string;
  format?: ModFormat;
  author?: string;
  authorUrl?: string;
  description?: string;
  homepage?: string;
  repository?: string;
  license?: string;
  categories?: string[];
  icon?: string;
  screenshots?: string[];
  isDesktopOnly?: boolean;
  permissions: ModPermission[];
  platforms: ModPlatform[];
  /** Path of the bundle inside the mod folder, e.g. `main.js`. */
  entry: string;
}

export type ManifestCheck = { ok: true; manifest: ModManifest } | { ok: false; errors: string[] };

const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const OBSIDIAN_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const PORT = /^[1-9]\d{0,4}$/;

function isValidHost(value: string): boolean {
  const colon = value.indexOf(":");
  const host = colon === -1 ? value : value.slice(0, colon);
  if (colon !== -1) {
    const portStr = value.slice(colon + 1);
    if (!PORT.test(portStr)) return false;
    const port = Number(portStr);
    if (port < 1 || port > 65535) return false;
  }
  if (host.length === 0 || host.length > 253) return false;
  return host.split(".").every((label) => HOST_LABEL.test(label));
}

function isPermission(value: unknown): value is ModPermission {
  if (typeof value !== "string") return false;
  if (value.startsWith("network:")) return isValidHost(value.slice("network:".length));
  return (MOD_PERMISSIONS as readonly string[]).includes(value);
}

/**
 * Checks whether a mod's declared permission list satisfies `needed`.
 * `workspace:read`/`files:read` and `workspace:write`/`files:write` are aliases
 * so older manifests stay compatible while new manifests can use `workspace:*`.
 */
export function hasPermission(granted: readonly ModPermission[], needed: ModPermission): boolean {
  if (needed === "workspace:read" || needed === "files:read") {
    return granted.includes("workspace:read") || granted.includes("files:read");
  }
  if (needed === "workspace:write" || needed === "files:write") {
    return granted.includes("workspace:write") || granted.includes("files:write");
  }
  if (needed.startsWith("network:")) {
    const target = needed.slice("network:".length).toLowerCase();
    return granted.some((p) => p.startsWith("network:") && p.slice("network:".length).toLowerCase() === target);
  }
  return granted.includes(needed);
}

/** Plain-English badge copy for a mod permission (used in Settings → Mods and mods.weaveforge.org). */
export function describePermission(permission: ModPermission): PermissionDescription {
  switch (permission) {
    case "workspace:read":
    case "files:read":
      return {
        id: permission,
        label: "Read workspace",
        summary: "Read papers, notes, canvases, plans, logbook, experiments, reports, and workspace files.",
        risk: "low",
      };
    case "workspace:write":
    case "files:write":
      return {
        id: permission,
        label: "Edit workspace",
        summary: "Create, edit, or delete papers, notes, canvases, plans, logbook, experiments, reports, and workspace files.",
        risk: "medium",
      };
    case "ui:theme":
      return {
        id: permission,
        label: "Register themes",
        summary: "Add custom Light or Dark themes to Settings → Appearance.",
        risk: "low",
      };
    case "clipboard":
      return {
        id: permission,
        label: "Clipboard",
        summary: "Read from or write to your system clipboard.",
        risk: "low",
      };
    case "ai":
      return {
        id: permission,
        label: "AI assistant",
        summary: "Invoke AI assistant tools and suggest changes.",
        risk: "medium",
      };
    default: {
      const host = permission.slice("network:".length);
      return {
        id: permission,
        label: `Network (${host})`,
        summary: `Send network requests to ${host}.`,
        risk: "high",
      };
    }
  }
}

function entryInsideFolder(entry: string): boolean {
  if (!entry.endsWith(".js") || entry.startsWith("/") || entry.includes(":")) return false;
  const parts = entry.split(/[\\/]/);
  if (!parts.every((part) => part !== "" && part !== "." && part !== "..")) return false;
  return parts[parts.length - 1] !== ".js";
}

function stringList(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/**
 * True when a parsed manifest.json looks like an Obsidian community plugin
 * manifest (has id/name/version/minAppVersion, omits WeaveForge's permissions,
 * platforms, and entry fields — or explicitly sets `isDesktopOnly`).
 */
export function isObsidianManifestShape(m: Record<string, unknown>): boolean {
  return (
    m.permissions === undefined &&
    m.platforms === undefined &&
    m.entry === undefined &&
    (typeof m.isDesktopOnly === "boolean" || typeof m.minAppVersion === "string")
  );
}

/**
 * Checks a parsed manifest.json from the folder `folder`. Accepts both native
 * WeaveForge mod manifests and standard Obsidian community plugin manifests
 * (normalized with `format: "obsidian"`, `entry: "main.js"`).
 */
export function checkManifest(raw: unknown, folder: string): ManifestCheck {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["manifest.json must be a JSON object"] };
  }
  const m = raw as Record<string, unknown>;
  const isObsidian = isObsidianManifestShape(m);
  const errors: string[] = [];

  if (typeof m.id !== "string" || !(isObsidian ? OBSIDIAN_ID : ID).test(m.id)) {
    errors.push("id must be 2-64 lowercase letters, digits or dashes");
  } else if (m.id !== folder) {
    errors.push(`id "${m.id}" must match its folder "${folder}"`);
  }
  if (typeof m.name !== "string" || m.name.trim() === "") errors.push("name is required");
  if (typeof m.version !== "string" || !VERSION.test(m.version)) errors.push("version must be x.y.z");
  if (typeof m.minAppVersion !== "string" || !VERSION.test(m.minAppVersion)) {
    errors.push("minAppVersion must be x.y.z");
  }
  for (const key of ["author", "authorUrl", "description", "homepage", "repository", "license", "icon"] as const) {
    if (m[key] !== undefined && typeof m[key] !== "string") errors.push(`${key} must be text`);
  }
  for (const key of ["categories", "screenshots"] as const) {
    if (m[key] !== undefined) {
      const list = stringList(m[key]);
      if (!list || !list.every((item) => typeof item === "string")) {
        errors.push(`${key} must be a list of strings`);
      }
    }
  }

  if (isObsidian) {
    if (errors.length > 0) return { ok: false, errors };
    const manifest: ModManifest = {
      id: m.id as string,
      name: m.name as string,
      version: m.version as string,
      minAppVersion: m.minAppVersion as string,
      format: "obsidian",
      ...(typeof m.author === "string" ? { author: m.author } : {}),
      ...(typeof m.authorUrl === "string" ? { authorUrl: m.authorUrl } : {}),
      ...(typeof m.description === "string" ? { description: m.description } : {}),
      ...(typeof m.authorUrl === "string" && !m.homepage ? { homepage: m.authorUrl } : {}),
      ...(typeof m.isDesktopOnly === "boolean" ? { isDesktopOnly: m.isDesktopOnly } : {}),
      permissions: ["workspace:read", "workspace:write"],
      platforms: m.isDesktopOnly === true ? ["desktop"] : ["desktop", "web", "phone"],
      entry: "main.js",
    };
    return { ok: true, manifest };
  }

  const permissions = stringList(m.permissions);
  if (!permissions || !permissions.every(isPermission)) {
    errors.push(`permissions must be a list of ${MOD_PERMISSIONS.join(", ")} or network:<host>`);
  }
  const platforms = stringList(m.platforms);
  if (
    !platforms ||
    platforms.length === 0 ||
    !platforms.every((p) => (MOD_PLATFORMS as readonly unknown[]).includes(p))
  ) {
    errors.push(`platforms must list at least one of ${MOD_PLATFORMS.join(", ")}`);
  }
  if (typeof m.entry !== "string" || !entryInsideFolder(m.entry)) {
    errors.push("entry must be a .js file inside the mod folder");
  }

  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, manifest: { ...(m as unknown as ModManifest), format: "weaveforge" } };
}

const SEMVER_TUPLE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersionTuple(version: string): [number, number, number] | null {
  const match = SEMVER_TUPLE.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when `appVersion` is `minVersion` or newer. Pre-release/build suffixes (e.g. `1.0.0-rc.1`) are stripped for the numeric check. */
export function appVersionAtLeast(minVersion: string, appVersion: string): boolean {
  const min = parseVersionTuple(minVersion);
  const app = parseVersionTuple(appVersion);
  if (!min || !app) return false;
  for (let i = 0; i < 3; i++) {
    const diff = app[i]! - min[i]!;
    if (diff !== 0) return diff > 0;
  }
  return true;
}
