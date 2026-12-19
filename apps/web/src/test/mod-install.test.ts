/**
 * Installing a mod: from a picked folder or a GitHub repo, into
 * `.weaveforge/mods/<id>/`. A bad manifest installs nothing.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { fetchGithubMod, installMod, modFromFolder, parseGithubRepo } from "../lib/mods/install";

const MANIFEST = JSON.stringify({
  id: "word-count",
  name: "Word count",
  version: "1.2.0",
  minAppVersion: "0.9.14",
  permissions: ["files:read"],
  platforms: ["desktop", "web"],
  entry: "main.js",
});

function memoryFs() {
  const files = new Map<string, string>();
  return {
    files,
    async writeFile(path: string, data: string | Uint8Array) {
      files.set(path, String(data));
    },
    async mkdirp() {},
  };
}

test("a GitHub URL names its repo; other text does not", () => {
  assert.deepEqual(parseGithubRepo("https://github.com/someone/wf-word-count"), { owner: "someone", repo: "wf-word-count" });
  assert.deepEqual(parseGithubRepo("github.com/someone/wf-word-count.git/"), { owner: "someone", repo: "wf-word-count" });
  assert.deepEqual(parseGithubRepo("someone/wf-word-count"), { owner: "someone", repo: "wf-word-count" });
  assert.equal(parseGithubRepo("https://gitlab.com/a/b"), null);
  assert.equal(parseGithubRepo("not a url"), null);
});

test("install writes the manifest, the entry and the styles under the mod's id", async () => {
  const fs = memoryFs();
  const result = await installMod(fs, { manifest: MANIFEST, entry: "export default {}", styles: ".a{}" });
  assert.deepEqual(result, { ok: true, id: "word-count" });
  assert.deepEqual([...fs.files.keys()].sort(), [
    ".weaveforge/mods/word-count/main.js",
    ".weaveforge/mods/word-count/manifest.json",
    ".weaveforge/mods/word-count/styles.css",
  ]);
});

test("a bad manifest or a missing entry installs nothing", async () => {
  const fs = memoryFs();
  const bad = await installMod(fs, { manifest: "{\"id\":\"x\"}", entry: "x" });
  assert.equal(bad.ok, false);
  const noEntry = await installMod(fs, { manifest: MANIFEST, entry: null });
  assert.deepEqual(noEntry, { ok: false, errors: ["main.js is missing"] });
  assert.equal(fs.files.size, 0);
});

test("a picked folder gives its manifest, entry and styles, wherever it sits", async () => {
  const picked = [
    { path: "word-count/manifest.json", text: async () => MANIFEST },
    { path: "word-count/main.js", text: async () => "ENTRY" },
    { path: "word-count/styles.css", text: async () => "CSS" },
    { path: "word-count/README.md", text: async () => "readme" },
  ];
  assert.deepEqual(await modFromFolder(picked), { manifest: MANIFEST, entry: "ENTRY", styles: "CSS" });
  assert.equal(await modFromFolder([{ path: "x/notes.md", text: async () => "" }]), null);
});

function fakeFetch(routes: Record<string, string | number>) {
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    const hit = routes[url];
    if (hit === undefined || typeof hit === "number") return { ok: false, status: hit ?? 404, text: async () => "", json: async () => ({}) };
    return { ok: true, status: 200, text: async () => hit, json: async () => JSON.parse(hit) };
  };
  return { fetch, asked };
}

test("a repo's latest release gives its files; styles are optional", async () => {
  const api = "https://api.github.com/repos/someone/wc";
  const f = fakeFetch({
    [`${api}/releases/latest`]: JSON.stringify({
      tag_name: "1.2.0",
      assets: [
        { name: "manifest.json", url: `${api}/releases/assets/1` },
        { name: "main.js", url: `${api}/releases/assets/2` },
      ],
    }),
    [`${api}/releases/assets/1`]: MANIFEST,
    [`${api}/releases/assets/2`]: "ENTRY",
  });
  assert.deepEqual(await fetchGithubMod({ owner: "someone", repo: "wc" }, f.fetch), { manifest: MANIFEST, entry: "ENTRY", styles: null });
});

test("a repo with no release falls back to the files on its default branch", async () => {
  const raw = "https://raw.githubusercontent.com/someone/wc/HEAD";
  const f = fakeFetch({
    "https://api.github.com/repos/someone/wc/releases/latest": 404,
    [`${raw}/manifest.json`]: MANIFEST,
    [`${raw}/main.js`]: "ENTRY",
    [`${raw}/styles.css`]: "CSS",
  });
  assert.deepEqual(await fetchGithubMod({ owner: "someone", repo: "wc" }, f.fetch), { manifest: MANIFEST, entry: "ENTRY", styles: "CSS" });
});

test("a repo with no manifest anywhere is an error, not a crash", async () => {
  const f = fakeFetch({});
  await assert.rejects(fetchGithubMod({ owner: "someone", repo: "wc" }, f.fetch), /manifest\.json/);
});
