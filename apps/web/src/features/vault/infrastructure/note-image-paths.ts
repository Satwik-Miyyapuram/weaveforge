/**
 * A note's pictures live in its ink folder as `image-<n>.<ext>`, beside its
 * stroke pages: `x/Methods.note.md` keeps them in `x/Methods.note.ink/`. No
 * user id and no random id in the name; trash, copy and git carry them with
 * the folder.
 *
 * In the app a picture is `vault:<workspace path>`, each segment
 * percent-encoded (parentheses and spaces too), so `](vault:…)` stays one
 * link for every `[^)\s]+` reader. On disk the note says
 * `](Methods.note.ink/image-1.webp)`, relative to itself, so a renamed project
 * folder or a note moved with its ink folder still finds its pictures.
 */
import { readyCore } from "@/lib/rust-core";

const IMAGE_FILE = /^image-(\d+)\.([A-Za-z0-9]+)$/;
const INK_DIR = ".ink";
const CANVAS = ".canvas";

/** One path segment, percent-encoded so no `(`, `)`, space or `/` is left in it. */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[()!*']/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function encodeImagePath(path: string): string {
  return path.split("/").map(encodeSegment).join("/");
}

function decodeSegments(ref: string): string[] | null {
  try {
    return ref.split("/").map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/** The folder a page's pictures go in: a note's ink folder, or `<name>.canvas.ink` for a canvas. Null for anything else. */
export function noteImageDir(pagePath: string): string | null {
  if (pagePath.endsWith(CANVAS)) return `${pagePath}${INK_DIR}`;
  if (!pagePath.endsWith(".md")) return null;
  try {
    return readyCore().inkStrokesDir(pagePath);
  } catch {
    return null;
  }
}

/** The workspace path a `vault:` ref names when it is a note picture (`….ink/image-<n>.<ext>`); null for any other ref. */
export function noteImagePathOf(ref: string): string | null {
  const segments = decodeSegments(ref);
  if (!segments || segments.length < 2) return null;
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("/") || s.includes("\\"))) return null;
  const file = segments[segments.length - 1]!;
  const dir = segments[segments.length - 2]!;
  if (!IMAGE_FILE.test(file) || !dir.endsWith(INK_DIR) || dir === INK_DIR) return null;
  return segments.join("/");
}

/** `image-<n>.<ext>`, one past the highest `image-<k>` in `names` (any extension). */
export function nextImageName(names: readonly string[], ext: string): string {
  let top = 0;
  for (const name of names) {
    const n = Number(IMAGE_FILE.exec(name)?.[1] ?? 0);
    if (n > top) top = n;
  }
  return `image-${top + 1}.${ext}`;
}

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** `](Methods.note.ink/image-1.webp)` on disk: a picture in a folder beside the note. */
const RELATIVE_IMAGE = /\]\(([^()\s/]+\/image-\d+\.[A-Za-z0-9]+)\)/g;
const VAULT = "vault:";
/** `](<prefix><ref>)`; prefixes are plain letters and a colon, so no escaping. */
const linkOf = (prefix: string) => new RegExp(`\\]\\(${prefix}([^)\\s]+)\\)`, "g");

/**
 * The note's on-disk relative picture links as the `vault:` refs the app reads.
 * A paper's summary reads the same with `paperimg:` as `prefix`.
 */
export function fromNoteRelativeImages(body: string, notePath: string, prefix = VAULT): string {
  const dir = parentOf(notePath);
  return body.replace(RELATIVE_IMAGE, (whole, link: string) => {
    const path = noteImagePathOf(dir ? `${encodeImagePath(dir)}/${link}` : link);
    return path ? `](${prefix}${encodeImagePath(path)})` : whole;
  });
}

/** The app's `vault:` (or `prefix`) picture refs in a folder beside the note, as the relative links the file keeps. */
export function toNoteRelativeImages(body: string, notePath: string, prefix = VAULT): string {
  const dir = parentOf(notePath);
  return body.replace(linkOf(prefix), (whole, ref: string) => {
    const path = noteImagePathOf(ref);
    if (!path) return whole;
    const folder = parentOf(parentOf(path));
    if (folder !== dir) return whole;
    return `](${encodeImagePath(path.slice(dir ? dir.length + 1 : 0))})`;
  });
}
