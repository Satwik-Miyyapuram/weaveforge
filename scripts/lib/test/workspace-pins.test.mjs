// One version per crate: a crate pinned in the root [workspace.dependencies] is taken
// from there (`workspace = true`), never pinned again in a member, so a bump in one
// place cannot leave the shell or a relay on the old version (F97-P2-17).
// A member with its own `repository` (wf-ink and the other split-out crates) is
// mirrored to its own repo and published on its own, so it pins its own
// versions; those pins must equal the root's.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Names in the root `[workspace.dependencies]` table. */
export function workspaceDependencyNames(rootToml) {
  const names = new Set();
  let inTable = false;
  for (const line of rootToml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) inTable = /^\s*\[workspace\.dependencies\]\s*$/.test(line);
    else if (inTable) {
      const name = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line)?.[1];
      if (name) names.add(name);
    }
  }
  return names;
}

/** `name` lines in a member manifest that pin their own version of a workspace crate. */
export function ownPins(memberToml, names) {
  const pins = [];
  for (const line of memberToml.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!match || !names.has(match[1])) continue;
    const value = match[2];
    if (/^"/.test(value) || /\bversion\s*=/.test(value)) pins.push(match[1]);
  }
  return pins;
}

/** `name -> version` for each pin in a manifest, in the string or the table form. */
export function pinVersions(toml, names) {
  const versions = new Map();
  for (const line of toml.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!match || !names.has(match[1])) continue;
    const version = /^"([^"]*)"/.exec(match[2])?.[1] ?? /\bversion\s*=\s*"([^"]*)"/.exec(match[2])?.[1];
    if (version !== undefined) versions.set(match[1], version);
  }
  return versions;
}

/** Whether a member manifest names its own repository, so it is mirrored and published alone. */
export function isMirrored(memberToml) {
  return /^repository\s*=\s*"/m.test(memberToml);
}

/** `file: name` for each pin in a mirrored member that differs from the root's. */
export function driftedPins(file, memberToml, rootToml, names) {
  const rootVersions = pinVersions(rootToml, names);
  return [...pinVersions(memberToml, names)]
    .filter(([name, version]) => rootVersions.get(name) !== version)
    .map(([name, version]) => `${file}: ${name} ${version} (root ${rootVersions.get(name) ?? "none"})`);
}

function memberManifests(rootToml) {
  const members = /^members\s*=\s*\[(.*)\]/m.exec(rootToml)?.[1] ?? "";
  const dirs = [...members.matchAll(/"([^"]+)"/g)].flatMap(([, entry]) => {
    if (!entry.endsWith("/*")) return [entry];
    const parent = entry.slice(0, -2);
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((dirent) => dirent.isDirectory())
      .map((dirent) => `${parent}/${dirent.name}`);
  });
  return dirs.map((dir) => `${dir}/Cargo.toml`).filter((file) => existsSync(join(root, file)));
}

test("no workspace member pins its own version of a workspace dependency", () => {
  const rootToml = readFileSync(join(root, "Cargo.toml"), "utf8");
  const names = workspaceDependencyNames(rootToml);
  assert.ok(names.has("serde") && names.has("tokio"), "the root table was read");
  const manifests = memberManifests(rootToml).filter((file) => !isMirrored(readFileSync(join(root, file), "utf8")));
  assert.ok(manifests.includes("apps/shell/Cargo.toml"), "the shell is a member");
  const found = manifests.flatMap((file) =>
    ownPins(readFileSync(join(root, file), "utf8"), names).map((name) => `${file}: ${name}`),
  );
  assert.deepEqual(found, [], "use `{ workspace = true, features = [...] }` instead");
});

test("a mirrored member pins the same versions as the root", () => {
  const rootToml = readFileSync(join(root, "Cargo.toml"), "utf8");
  const names = workspaceDependencyNames(rootToml);
  const manifests = memberManifests(rootToml).filter((file) => isMirrored(readFileSync(join(root, file), "utf8")));
  assert.ok(manifests.includes("crates/wf-ink/Cargo.toml"), "wf-ink is a mirrored member");
  const found = manifests.flatMap((file) => driftedPins(file, readFileSync(join(root, file), "utf8"), rootToml, names));
  assert.deepEqual(found, [], "pin the same version as the root");
});

test("a mirrored pin that differs from the root is drift, a missing one is not", () => {
  const names = new Set(["serde", "libm", "tokio"]);
  const rootToml = [
    "[workspace.dependencies]",
    'serde = { version = "=1.0.229", features = ["derive"] }',
    'libm = "=0.2.16"',
    'tokio = "=1"',
  ].join("\n");
  const member = ["[dependencies]", 'serde = { version = "=1.0.229", features = ["derive"] }', 'libm = "=0.2.15"'].join("\r\n");
  assert.deepEqual(driftedPins("m/Cargo.toml", member, rootToml, names), ["m/Cargo.toml: libm =0.2.15 (root =0.2.16)"]);
});

test("a member is mirrored when it names its own repository", () => {
  assert.equal(isMirrored('[package]\r\nname = "wf-ink"\r\nrepository = "https://github.com/x/wf-ink"\r\n'), true);
  assert.equal(isMirrored('[package]\nname = "wf-core"\nrepository.workspace = true\n'), false);
});

test("own pins are found in both the string and the table form", () => {
  const names = new Set(["serde", "tokio", "git2"]);
  const toml = [
    "[dependencies]",
    'serde = "=1.0.229"',
    'tokio = { version = "=1.54.1", features = ["rt"] }',
    "git2.workspace = true",
    'other = "=1.0.0"',
    "[dev-dependencies]",
    'tokio = { workspace = true, features = ["macros"] }',
  ].join("\r\n");
  assert.deepEqual(ownPins(toml, names), ["serde", "tokio"]);
});

test("the root table ends at the next header", () => {
  const toml = '[workspace.dependencies]\nserde = "=1"\n\n[workspace.lints.rust]\nunused_results = "deny"\n';
  assert.deepEqual([...workspaceDependencyNames(toml)], ["serde"]);
});
