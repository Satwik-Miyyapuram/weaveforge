import { MODS_DIR, checkManifest } from "@weaveforge/mod-api";
import type { IWorkspaceFs } from "@weaveforge/core";

/** A mod's files as text, before they are checked and written. */
export interface ModFilesToInstall {
  manifest: string;
  entry: string | null;
  styles?: string | null;
}

export type InstallResult = { ok: true; id: string } | { ok: false; errors: string[] };

/** `owner/repo` from a GitHub URL or a bare `owner/repo`; null for anything else. */
export function parseGithubRepo(text: string): { owner: string; repo: string } | null {
  const trimmed = text.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "").replace(/\.git$/, "");
  const parts = trimmed.split("/");
  if (parts[0] === "github.com") parts.shift();
  else if (parts.length !== 2 || parts[0]!.includes(".")) return null;
  const [owner, repo] = parts;
  const name = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  if (parts.length !== 2 || !owner || !repo || !name.test(owner) || !name.test(repo)) return null;
  return { owner, repo };
}

/**
 * Writes a checked mod to `.weaveforge/mods/<id>/`. Nothing is written when
 * the manifest is bad or the entry is missing.
 */
export async function installMod(
  fs: Pick<IWorkspaceFs, "writeFile" | "mkdirp">,
  files: ModFilesToInstall,
): Promise<InstallResult> {
  let raw: unknown;
  try {
    raw = JSON.parse(files.manifest);
  } catch {
    return { ok: false, errors: ["manifest.json is not valid JSON"] };
  }
  const id = (raw as { id?: unknown } | null)?.id;
  const check = checkManifest(raw, typeof id === "string" ? id : "");
  if (!check.ok) return { ok: false, errors: check.errors };
  if (files.entry === null) return { ok: false, errors: [`${check.manifest.entry} is missing`] };

  const base = `${MODS_DIR}/${check.manifest.id}`;
  const entryPath = `${base}/${check.manifest.entry}`;
  await fs.mkdirp(entryPath.slice(0, entryPath.lastIndexOf("/")));
  await fs.writeFile(`${base}/manifest.json`, files.manifest);
  await fs.writeFile(entryPath, files.entry);
  if (files.styles) await fs.writeFile(`${base}/styles.css`, files.styles);
  return { ok: true, id: check.manifest.id };
}

/** A picked folder's files (from `<input webkitdirectory>` or the desktop picker). */
export interface PickedFile {
  path: string;
  text(): Promise<string>;
}

/** The mod in a picked folder: its manifest, the entry it names, and styles. */
export async function modFromFolder(picked: readonly PickedFile[]): Promise<ModFilesToInstall | null> {
  const byName = (name: string) =>
    picked
      .filter((f) => f.path === name || f.path.endsWith(`/${name}`))
      .sort((a, b) => a.path.length - b.path.length)[0];
  const manifestFile = byName("manifest.json");
  if (!manifestFile) return null;
  const manifest = await manifestFile.text();
  let entryName = "main.js";
  try {
    const named = (JSON.parse(manifest) as { entry?: unknown }).entry;
    if (typeof named === "string") entryName = named;
  } catch {
    // installMod reports the bad manifest.
  }
  const dir = manifestFile.path.slice(0, manifestFile.path.length - "manifest.json".length);
  const at = (name: string) => picked.find((f) => f.path === `${dir}${name}`);
  const entry = at(entryName);
  const styles = at("styles.css");
  return { manifest, entry: entry ? await entry.text() : null, styles: styles ? await styles.text() : null };
}

interface FetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}
type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<FetchResponse>;

/**
 * A mod's files from GitHub: the latest release's assets when it has
 * `manifest.json` and the entry, else the files at the default branch's root.
 */
export async function fetchGithubMod(
  repo: { owner: string; repo: string },
  fetch: Fetch,
): Promise<ModFilesToInstall> {
  const api = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
  const text = async (url: string, headers?: Record<string, string>) => {
    try {
      const res = await fetch(url, headers ? { headers } : undefined);
      return res.ok ? res.text() : null;
    } catch {
      return null;
    }
  };

  try {
    const release = await fetch(`${api}/releases/latest`);
    if (release.ok) {
      const assets =
        ((await release.json()) as { assets?: { name: string; url: string; browser_download_url?: string }[] })
          .assets ?? [];
      const asset = async (name: string) => {
        const hit = assets.find((a) => a.name === name);
        if (!hit) return null;
        if (hit.browser_download_url) {
          const direct = await text(hit.browser_download_url);
          if (direct !== null) return direct;
        }
        return text(hit.url, { Accept: "application/octet-stream" });
      };
      const manifest = await asset("manifest.json");
      if (manifest !== null) {
        const entry = await asset(entryOf(manifest));
        if (entry !== null) return { manifest, entry, styles: await asset("styles.css") };
      }
    }
  } catch {
    // Fall through to default branch raw files.
  }

  const raw = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/HEAD`;
  const manifest = await text(`${raw}/manifest.json`);
  if (manifest === null) throw new Error(`No manifest.json in ${repo.owner}/${repo.repo} (release or default branch)`);
  return { manifest, entry: await text(`${raw}/${entryOf(manifest)}`), styles: await text(`${raw}/styles.css`) };
}

function entryOf(manifest: string): string {
  try {
    const entry = (JSON.parse(manifest) as { entry?: unknown }).entry;
    if (typeof entry === "string" && /^[\w./-]+$/.test(entry) && !entry.includes("..")) return entry;
  } catch {
    // Fall back to the default name; installMod reports the bad manifest.
  }
  return "main.js";
}
