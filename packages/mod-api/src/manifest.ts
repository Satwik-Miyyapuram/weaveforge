/** Where a mod may run. */
export const MOD_PLATFORMS = ["desktop", "web", "phone"] as const;
export type ModPlatform = (typeof MOD_PLATFORMS)[number];

/** Fixed permissions; `network:<host>` is the one open-ended form. */
export const MOD_PERMISSIONS = ["files:read", "files:write", "clipboard", "ai"] as const;
export type ModPermission = (typeof MOD_PERMISSIONS)[number] | `network:${string}`;

/** `<workspace>/.weaveforge/mods/<id>/manifest.json`. */
export interface ModManifest {
  id: string;
  name: string;
  version: string;
  minAppVersion: string;
  author?: string;
  description?: string;
  permissions: ModPermission[];
  platforms: ModPlatform[];
  /** Path of the bundle inside the mod folder, e.g. `main.js`. */
  entry: string;
}

export type ManifestCheck = { ok: true; manifest: ModManifest } | { ok: false; errors: string[] };

const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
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
 * Checks a parsed manifest.json from the folder `folder`. Reports every
 * problem at once so an author fixes them in one pass.
 */
export function checkManifest(raw: unknown, folder: string): ManifestCheck {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: ["manifest.json must be a JSON object"] };
  }
  const m = raw as Record<string, unknown>;
  const errors: string[] = [];

  if (typeof m.id !== "string" || !ID.test(m.id)) {
    errors.push("id must be 2-64 lowercase letters, digits or dashes");
  } else if (m.id !== folder) {
    errors.push(`id "${m.id}" must match its folder "${folder}"`);
  }
  if (typeof m.name !== "string" || m.name.trim() === "") errors.push("name is required");
  if (typeof m.version !== "string" || !VERSION.test(m.version)) errors.push("version must be x.y.z");
  if (typeof m.minAppVersion !== "string" || !VERSION.test(m.minAppVersion)) {
    errors.push("minAppVersion must be x.y.z");
  }
  for (const key of ["author", "description"] as const) {
    if (m[key] !== undefined && typeof m[key] !== "string") errors.push(`${key} must be text`);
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

  return errors.length > 0 ? { ok: false, errors } : { ok: true, manifest: m as unknown as ModManifest };
}

function parseVersionTuple(version: string): [number, number, number] | null {
  const core = version.split(/[-+]/, 1)[0] ?? "";
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : Number.NaN));
  if (nums.some(Number.isNaN)) return null;
  return [nums[0]!, nums[1]!, nums[2]!];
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
