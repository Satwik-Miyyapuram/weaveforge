/**
 * What the repository measures at this commit.
 *
 * Two generators need the same numbers — the architecture map in Markdown and
 * the atlas page — and a second copy of "how we count a line" is how the two
 * came to disagree. Counting lives here; both import it.
 *
 * Only files git is tracking are counted. Walking the working tree counted
 * whatever happened to be lying in it — a stale build directory, a scratch
 * script — so the same commit measured differently here and on CI.
 *
 * Content is read from the index too, not the working copy: a tracked file
 * edited but not staged (Next.js rewrites `apps/web/next-env.d.ts` on every
 * dev run) skewed the counts the same way. In a pre-commit hook the index is
 * the commit; on CI it is the checkout.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const CODE = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".css", ".sql", ".rs"]);

export const TRACKED = execFileSync("git", ["ls-files", "-z"], {
  cwd: ROOT,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean);

/** Digits a reader can scan, grouped the way they read them. */
export const n = (value) => value.toLocaleString("en-US");

/**
 * The staged content of each path, as the next commit will hold it. Paths that
 * are not in the index are left out.
 */
export function readIndex(root, rels) {
  const files = new Map();
  if (!rels.length) return files;
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: rels.map((rel) => `:${rel}
`).join(""),
    maxBuffer: 1024 * 1024 * 1024,
  });
  let at = 0;
  for (const rel of rels) {
    const eol = out.indexOf(10, at);
    const header = out.toString("utf8", at, eol);
    at = eol + 1;
    if (header.endsWith(" missing")) continue;
    const size = Number(header.split(" ")[2]);
    files.set(rel, out.toString("utf8", at, at + size));
    at += size + 1;
  }
  return files;
}

/** Text a generator reads: loaded from the index in one `git cat-file` call. */
const TEXT = new Set([...CODE, ".md", ".json", ".html"]);
let staged;

export function read(rel) {
  staged ??= readIndex(ROOT, TRACKED.filter((f) => TEXT.has(path.extname(f))));
  const text = staged.get(rel) ?? readIndex(ROOT, [rel]).get(rel);
  // Not in the index at all: a generated output, read where it was written.
  return text ?? readFileSync(path.join(ROOT, rel), "utf8");
}

/** Counted the way `wc -l` counts: a trailing newline does not open a line. */
function lineCount(text) {
  if (!text) return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

export function measure({ dir, unit }) {
  let lines = 0;
  let files = 0;
  for (const rel of TRACKED) {
    if (!rel.startsWith(`${dir}/`)) continue;
    const ext = path.extname(rel);
    if (unit === "files") {
      if (ext === ".sql" || ext === ".md") files += 1;
      continue;
    }
    if (!CODE.has(ext)) continue;
    files += 1;
    lines += lineCount(read(rel));
  }
  return { lines, files };
}

/** Tracked files directly under `dir`, or anywhere beneath it. */
export function filesUnder(dir, { ext } = {}) {
  return TRACKED.filter(
    (rel) => rel.startsWith(`${dir}/`) && (!ext || path.extname(rel) === ext),
  );
}

/** Every line of every tracked file under `dir`, whatever its extension. */
export function linesUnder(dir, ext) {
  return filesUnder(dir, { ext }).reduce((sum, rel) => sum + lineCount(read(rel)), 0);
}

/**
 * The feature slices of a source tree, in the order a reader would list them.
 *
 * A slice is a directory under `features/`, so this asks the tree rather than
 * a list someone has to remember to extend.
 */
export function featureSlices(dir) {
  const prefix = `${dir}/features/`;
  const names = new Set();
  for (const rel of TRACKED) {
    if (!rel.startsWith(prefix)) continue;
    const name = rel.slice(prefix.length).split("/")[0];
    if (name && !name.includes(".")) names.add(name);
  }
  return [...names].sort();
}

/** `0001 → 0120`, read off the migration filenames rather than remembered. */
export function migrations() {
  const files = filesUnder("db/migrations", { ext: ".sql" }).sort();
  const numberOf = (rel) => path.basename(rel).split("_")[0];
  return {
    count: files.length,
    first: files.length ? numberOf(files[0]) : "",
    last: files.length ? numberOf(files[files.length - 1]) : "",
    lines: linesUnder("db/migrations", ".sql"),
  };
}

/** Next.js routes: a `page.tsx` is a page, a `route.ts` is an API route. */
export function webRoutes() {
  const app = filesUnder("apps/web/src/app");
  return {
    pages: app.filter((rel) => path.basename(rel) === "page.tsx").length,
    apiRoutes: app.filter((rel) => path.basename(rel) === "route.ts").length,
  };
}

/** Every `case "name":` in a dispatch switch, in the order the code lists them. */
export function switchCases(rel) {
  return [...read(rel).matchAll(/case "([a-z_]+)":/g)].map((match) => match[1]);
}

/**
 * Parse searchable workspace entity kind names (all `ENTITY_DIRS` except `InkPage`)
 * from `crates/wf-core/src/sync/folder_layout.rs`.
 */
export function parseSearchKinds(folderLayoutSource) {
  const asStrBlock = /pub const fn as_str[\s\S]*?match self \{([\s\S]*?)\n\s*\}/.exec(folderLayoutSource)?.[1] ?? "";
  const names = new Map(
    [...asStrBlock.matchAll(/Self::(\w+)\s*=>\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]),
  );
  const dirsBlock = /pub const ENTITY_DIRS:[\s\S]*?=\s*&\[([\s\S]*?)\];/.exec(folderLayoutSource)?.[1] ?? "";
  const kinds = [];
  for (const m of dirsBlock.matchAll(/WorkspaceEntityType::(\w+)/g)) {
    if (m[1] === "InkPage") continue;
    const name = names.get(m[1]);
    if (name) kinds.push(name);
  }
  return kinds;
}

/**
 * Parse the local MCP server's tools as `{ name, description }` from Rust `tool("name", ...)` calls.
 * Handles both plain string literals and `&format!("...", ...)` descriptions.
 */
export function parseWorkspaceMcpTools(source, searchKinds = []) {
  const draftNote = /\bconst\s+DRAFT_NOTE:\s*&str\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(source)?.[1] ?? "";
  const pageSpan = /\bconst\s+DEFAULT_PAGE_SPAN:\s*\w+\s*=\s*(\d+)/.exec(source)?.[1] ?? "";
  const inlineKindsBlock = /\bconst\s+SEARCH_KINDS:\s*&\[&str\]\s*=\s*&\[([\s\S]*?)\];/.exec(source)?.[1];
  const resolvedKinds = inlineKindsBlock
    ? [...inlineKindsBlock.matchAll(/"([^"]+)"/g)].map((m) => m[1])
    : searchKinds;
  const kindsJoined = resolvedKinds.join(", ");
  return [
    ...source.matchAll(/\btool\(\s*"([a-z_]+)",\s*(?:&format!\(\s*)?"((?:[^"\\]|\\.)*)"/g),
  ].map((match) => ({
    name: match[1],
    description: match[2]
      .replaceAll("{DRAFT_NOTE}", draftNote)
      .replaceAll("{DEFAULT_PAGE_SPAN}", pageSpan)
      .replace("{}", kindsJoined),
  }));
}

/** The local MCP server's tools as `{ name, description }`, read from `tool("name", ...)` in Rust. */
export function workspaceMcpTools() {
  const searchKinds = parseSearchKinds(read("crates/wf-core/src/sync/folder_layout.rs"));
  return parseWorkspaceMcpTools(read("apps/shell/src/local_http/mcp_tools.rs"), searchKinds);
}

/** The assistant's tools by kind, read from the dispatch and the desktop server. */
export function mcpToolNames() {
  const relay = switchCases("apps/web/src/features/ai-assistant/infrastructure/mcp-browser-relay.ts");
  const workspace = workspaceMcpTools().map((tool) => tool.name);
  return {
    reads: relay.filter((tool) => !tool.startsWith("suggest_")),
    proposals: relay.filter((tool) => tool.startsWith("suggest_")),
    workspace,
  };
}
