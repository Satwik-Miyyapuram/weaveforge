/**
 * The template and every example must be a mod the app can load as-is:
 * a valid manifest, and an entry whose onload registers what it promises.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { checkManifest, startMod } from "../../../packages/mod-api/src/index.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const FOLDERS = ["template", "examples/word-count", "examples/bar-chart", "examples/plain-text-export"];

/** A stand-in ModApi that records every register call. */
function fakeApi(id) {
  const added = [];
  const register = (kind) => (item) => {
    added.push({ kind, item });
    return () => {};
  };
  const api = {
    id,
    tools: { call: async () => null },
    ui: Object.fromEntries(
      ["Command", "ContextMenu", "ToolbarButton", "HomeCard", "SidePanel", "Page"].map((k) => [`register${k}`, register(k)]),
    ),
    files: { registerView: register("View"), registerImporter: register("Importer"), registerExporter: register("Exporter") },
    markdown: { registerCodeBlock: register("CodeBlock") },
    settings: { get: () => undefined, set: () => {} },
  };
  return { api, added };
}

async function load(folder) {
  const manifest = JSON.parse(await readFile(join(root, folder, "manifest.json"), "utf8"));
  const check = checkManifest(manifest, manifest.id);
  assert.ok(check.ok, `${folder}: ${check.ok ? "" : check.errors.join("; ")}`);
  const mod = await import(pathToFileURL(join(root, folder, manifest.entry)).href);
  const { api, added } = fakeApi(manifest.id);
  const started = await startMod(mod.default ?? mod, api);
  assert.ok(started.ok, `${folder} failed to start`);
  return { manifest, mod, added };
}

for (const folder of FOLDERS) {
  test(`${folder} has a valid manifest and starts`, async () => {
    const { added } = await load(folder);
    assert.ok(added.length > 0, "registers nothing");
  });
}

test("word-count adds a page and counts words", async () => {
  const { mod, added } = await load("examples/word-count");
  assert.deepEqual(added.map((a) => a.kind), ["Page"]);
  assert.deepEqual(mod.count("Hello, brave  new\nworld!"), { words: 4, characters: 24, minutes: 1 });
  assert.deepEqual(mod.count("   "), { words: 0, characters: 3, minutes: 0 });
});

test("bar-chart draws ```bars blocks and escapes labels", async () => {
  const { added } = await load("examples/bar-chart");
  const block = added.find((a) => a.kind === "CodeBlock").item;
  assert.equal(block.language, "bars");
  const el = { innerHTML: "" };
  block.render(el, "Mon: 3\n<b>Tue</b>: 6\nnot a bar\n");
  assert.equal((el.innerHTML.match(/class="bar-row"/g) ?? []).length, 2);
  assert.match(el.innerHTML, /&lt;b&gt;Tue&lt;\/b&gt;/);
  assert.match(el.innerHTML, /width:\s*100%/);
  assert.match(el.innerHTML, /width:\s*50%/);
});

test("plain-text-export strips markdown into a .txt", async () => {
  const { added } = await load("examples/plain-text-export");
  const exporter = added.find((a) => a.kind === "Exporter").item;
  assert.equal(exporter.extension, ".txt");
  const text = await exporter.export({
    title: "Notes",
    body: "# Heading\n\nSome **bold** and _italic_ with a [link](https://x.org) and [[Other note]].\n\n- item\n> quote\n`code`",
  });
  assert.equal(text, "Notes\n\nHeading\n\nSome bold and italic with a link and Other note.\n\nitem\nquote\ncode\n");
});
