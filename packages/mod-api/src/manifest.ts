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
const HOST = /^[a-z0-9.-]+(:\d+)?$/i;

function isPermission(value: unknown): value is ModPermission {
  if (typeof value !== "string") return false;
  if (value.startsWith("network:")) return HOST.test(value.slice("network:".length));
  return (MOD_PERMISSIONS as readonly string[]).includes(value);
}

function entryInsideFolder(entry: string): boolean {
  if (!entry.endsWith(".js") || entry.startsWith("/") || entry.includes(":")) return false;
  return entry.split(/[\\/]/).every((part) => part !== "" && part !== "..");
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

/** True when `appVersion` is `minVersion` or newer. Both are x.y.z. */
export function appVersionAtLeast(minVersion: string, appVersion: string): boolean {
  const min = minVersion.split(".").map(Number);
  const app = appVersion.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (app[i] ?? 0) - (min[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}
