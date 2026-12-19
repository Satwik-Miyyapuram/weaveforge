import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import { readyCore } from "@/lib/rust-core";

/**
 * The element id a `#heading` / `#^blockid` hash points at. A malformed escape
 * (`#%E0`) would make `decodeURIComponent` throw inside an effect and blank the
 * note, so it is used as written instead.
 */
export function hashTargetId(hash: string): string {
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

/** One note image: a failed fetch drops the image, and the log says which. */
export async function assetOrNull(fetch: (path: string) => Promise<Blob | null>, path: string): Promise<Blob | null> {
  try {
    return await fetch(path);
  } catch (err) {
    logToApp({
      level: "warn",
      source: "vault",
      message: "A note image could not load",
      detail: `${path}: ${formatError(err)}`,
    });
    return null;
  }
}

/**
 * The pictures an ink page's figure lines place. Their paths may hold spaces
 * and parentheses (`notes/Untitled (2).note.md/f.webp`), which the plain image
 * scan stops at, so the figure reader finds them instead.
 */
export function figurePathsInBody(body: string): string[] {
  return [...new Set(readyCore().inkPageFigures(body).map((figure) => figure.path))];
}

/**
 * Each figure line pointed at its loaded picture. A figure not loaded yet is
 * left out, since a path with a space would otherwise show as its source.
 */
export function withFigureUrls(body: string, urls: ReadonlyMap<string, string>): string {
  const paths = figurePathsInBody(body);
  if (paths.length === 0) return body;
  const prefix = readyCore().vaultImagePrefix();
  const lines: string[] = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    const path = trimmed.startsWith("![figure") ? paths.find((p) => trimmed.endsWith(`](${prefix}${p})`)) : undefined;
    if (path === undefined) lines.push(line);
    else if (urls.has(path)) lines.push(line.replace(`](${prefix}${path})`, `](${urls.get(path)})`));
  }
  return lines.join("\n");
}
