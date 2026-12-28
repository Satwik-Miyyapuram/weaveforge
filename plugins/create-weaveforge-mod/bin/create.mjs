#!/usr/bin/env node
// create-weaveforge-mod <id> [--from <example>] [--into <folder>]
// Copies the template, or one of the examples, into <folder>/<id> and names it.
import { cp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const USAGE = "Usage: create-weaveforge-mod <id> [--from <example>] [--into <folder>]";
const root = fileURLToPath(new URL("..", import.meta.url));

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function exists(path) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** "my-cool-mod" → "My cool mod". */
function nameFrom(id) {
  const words = id.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      from: { type: "string" },
      into: { type: "string" },
    },
  });
} catch (error) {
  fail(`${error.message}\n${USAGE}`);
}

const [id, ...extra] = parsed.positionals;
if (!id || extra.length > 0) fail(USAGE);
if (!ID.test(id)) fail(`"${id}" is not a mod id: use 2-64 lowercase letters, digits or dashes.`);

const { from, into } = parsed.values;
if (from !== undefined && (!from || from.startsWith("--"))) {
  fail("Option '--from' requires an example name.");
}
if (into !== undefined && (!into || into.startsWith("--"))) {
  fail("Option '--into' requires a folder path.");
}

const examples = await readdir(join(root, "examples"));
if (from !== undefined && !examples.includes(from)) fail(`No example "${from}". Pick one of: ${examples.join(", ")}.`);

const source = from === undefined ? join(root, "template") : join(root, "examples", from);
const target = join(into ?? process.cwd(), id);
if (await exists(target)) fail(`${target} already exists.`);

await cp(source, target, { recursive: true });
const manifestPath = join(target, "manifest.json");
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
manifest.id = id;
if (from === undefined) manifest.name = nameFrom(id);
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Created ${target}. Copy it into <workspace>/.weaveforge/mods/ and turn it on in Settings → Mods.`);
