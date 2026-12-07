/**
 * The browser's files live in the GitHub repo: the first sync clones it into
 * OPFS and fetches every file, later syncs pull and push, and a refused token
 * is dropped so the app asks for GitHub again.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, beforeEach, test } from "node:test";

import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";

import { loadTestCore } from "@/lib/test/load-test-core";

import type { GithubDeviceDeps } from "../infrastructure/github-device";
import type { CommitOutcome, FileChange, GitRemote, RemoteHead } from "../infrastructure/opfs-clone";
import {
  finishWebGithubConnect,
  forgetWebGithubToken,
  onWebGithubChange,
  startWebGithubConnect,
  WEB_GITHUB_SESSION_KEY,
  webGithubToken,
} from "../application/web-github";
import { announcingFs, createWebSync, onBrowserFileSaved, WEB_RECONNECT_MESSAGE, withWebGithubToken } from "../application/web-sync";
import { onOutsideEditsTakenIn, reportPulledChanges } from "../application/workspace-folder";

before(async () => {
  await loadTestCore();
});

const enc = (text: string) => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const sha1 = (bytes: Uint8Array) => createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");

class FakeRemote implements GitRemote {
  head_ = "c0";
  files = new Map<string, Uint8Array>();
  private n = 0;
  constructor(initial: Record<string, string>) {
    for (const [path, text] of Object.entries(initial)) this.files.set(path, enc(text));
  }
  async head(): Promise<RemoteHead> {
    return { commit: this.head_, files: [...this.files].map(([path, bytes]) => ({ path, sha: sha1(bytes) })) };
  }
  async blob(sha: string): Promise<Uint8Array> {
    for (const bytes of this.files.values()) if (sha1(bytes) === sha) return bytes;
    throw new Error(`no blob ${sha}`);
  }
  async commit(parent: string, changes: readonly FileChange[]): Promise<CommitOutcome> {
    if (parent !== this.head_) return { kind: "behind" };
    for (const change of changes) {
      if (change.bytes) this.files.set(change.path, change.bytes);
      else this.files.delete(change.path);
    }
    this.head_ = `c${++this.n}`;
    return { kind: "pushed", commit: this.head_ };
  }
}

let store: Record<string, string>;
const g = globalThis as { window?: unknown };

beforeEach(() => {
  store = {};
  g.window = {
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => void (store[k] = v),
      removeItem: (k: string) => void delete store[k],
    },
  };
  forgetWebGithubToken();
});

/** Connect GitHub against a fake relay and API, leaving token "gho_x" and repo octo/weaveforge-thesis. */
async function connect(): Promise<void> {
  const routes: Record<string, unknown> = {
    "POST /api/github/device/code": { device_code: "dc", user_code: "AB-12", verification_uri: "https://github.com/login/device", interval: 1 },
    "GET /user": { login: "octo" },
    "GET /user/repos?affiliation=owner&visibility=private&sort=pushed&per_page=100": [
      { name: "weaveforge-thesis", full_name: "octo/weaveforge-thesis", private: true, owner: { login: "octo" }, default_branch: "trunk", pushed_at: "2026-12-01" },
    ],
  };
  const d: GithubDeviceDeps = {
    fetch: (async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url.replace("https://api.github.com", "").replace("relay:", "")}`;
      return key in routes ? new Response(JSON.stringify(routes[key]), { status: 200 }) : new Response("{}", { status: 404 });
    }) as typeof fetch,
    relay: (p) => `relay:${p}`,
    readPoll: (() => ({ kind: "token", token: "gho_x" })) as GithubDeviceDeps["readPoll"],
    sleep: () => Promise.resolve(),
  };
  await startWebGithubConnect(d);
  await finishWebGithubConnect(d);
}

function setup(initial: Record<string, string>) {
  const remote = new FakeRemote(initial);
  const fs = new MemoryWorkspaceFs();
  const reported: string[][] = [];
  const used: string[] = [];
  const sync = createWebSync({
    fs: async () => fs,
    remote: (repo) => {
      used.push(`${repo.repo}@${repo.branch}`);
      return remote;
    },
    report: (paths) => reported.push([...paths]),
    now: () => Date.parse("2026-12-03T10:00:00Z"),
  });
  return { remote, fs, reported, used, sync };
}

test("without a token auto-sync sees the remote as off", async () => {
  const { sync } = setup({});
  assert.deepEqual(await sync.remote(), { url: null, hasToken: false });
  await connect();
  assert.deepEqual(await sync.remote(), { url: "https://github.com/octo/weaveforge-thesis.git", hasToken: true });
});

test("the first sync clones the repo's branch and fetches every file", async () => {
  await connect();
  const { fs, reported, used, sync } = setup({ "p/a.md": "A", "p/b.md": "B" });
  const outcome = await sync.sync();
  assert.deepEqual(used, ["octo/weaveforge-thesis@trunk"]);
  assert.equal(await fs.readText("p/a.md"), "A");
  assert.equal(await fs.readText("p/b.md"), "B");
  assert.deepEqual(reported, [["p/a.md", "p/b.md"]]);
  assert.equal(outcome.pulled.pull?.kind, "merged");
  assert.equal(outcome.pushed?.push?.kind, "pushed");
});

test("a later sync pushes a browser edit and, with nothing new, reports nothing", async () => {
  await connect();
  const { remote, fs, reported, sync } = setup({ "p/a.md": "A" });
  await sync.sync();
  await fs.writeFile("p/a.md", "A, edited in the browser");
  const outcome = await sync.sync();
  assert.equal(dec(remote.files.get("p/a.md")!), "A, edited in the browser");
  assert.equal(reported.length, 1, "only the first sync reported");
  assert.equal(outcome.pulled.pull?.kind, "up-to-date");
});

test("a browser file at a path the repo also has keeps both copies", async () => {
  await connect();
  const { remote, fs, sync } = setup({ "p/a.md": "from GitHub" });
  await fs.writeFile("p/a.md", "made in this browser first");
  await sync.sync();
  assert.equal(await fs.readText("p/a.md"), "from GitHub");
  const copies = (await fs.list("p")).filter((e) => e.path.includes("conflict"));
  assert.equal(copies.length, 1);
  assert.equal(dec(remote.files.get("p/a.md")!), "from GitHub");
});

test("a sync with no repo connected fails", async () => {
  const { sync } = setup({});
  await assert.rejects(sync.sync(), /Connect GitHub/);
});

test("a GitHub call without a token asks to reconnect", async () => {
  await assert.rejects(withWebGithubToken(async () => new Response("{}")), new RegExp(WEB_RECONNECT_MESSAGE));
});

test("a refused token is dropped and announced", async () => {
  await connect();
  let heard = 0;
  const off = onWebGithubChange(() => heard++);
  const ok = await withWebGithubToken(async (token) => new Response(token));
  assert.equal(await ok.text(), "gho_x");
  await assert.rejects(withWebGithubToken(async () => new Response("{}", { status: 401 })), new RegExp(WEB_RECONNECT_MESSAGE));
  assert.equal(webGithubToken(), null);
  assert.equal(heard, 1);
  off();
});

test("with no token in memory a GitHub call refreshes it first", async () => {
  const seen: string[] = [];
  const response = await withWebGithubToken(async (token) => (seen.push(token), new Response("ok")), async () => "ghu_b");
  assert.equal(await response.text(), "ok");
  assert.deepEqual(seen, ["ghu_b"]);
});

test("a refused token is refreshed once and the call retried", async () => {
  await connect();
  const seen: string[] = [];
  const response = await withWebGithubToken(
    async (token) => (seen.push(token), new Response("{}", { status: token === "gho_x" ? 401 : 200 })),
    async () => "ghu_b",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(seen, ["gho_x", "ghu_b"]);
});

test("when the refreshed token is refused too, it is dropped and the app asks to reconnect", async () => {
  await connect();
  let refreshes = 0;
  await assert.rejects(
    withWebGithubToken(async () => new Response("{}", { status: 401 }), async () => (refreshes++, "ghu_b")),
    new RegExp(WEB_RECONNECT_MESSAGE),
  );
  assert.equal(refreshes, 1);
  assert.equal(webGithubToken(), null);
});

test("after a reload a kept sign-in counts as a token for auto-sync", async () => {
  await connect();
  forgetWebGithubToken();
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  const { sync } = setup({});
  assert.equal((await sync.remote()).hasToken, true);
});

test("pulled paths are announced like outside edits", () => {
  const heard: Array<readonly string[]> = [];
  const off = onOutsideEditsTakenIn((_n, paths) => heard.push(paths));
  reportPulledChanges([]);
  reportPulledChanges(["p/a.md"]);
  off();
  assert.deepEqual(heard, [["p/a.md"]]);
});

test("browser saves are announced so auto-sync pushes them; reads and device-local files are not", async () => {
  const fs = announcingFs(new MemoryWorkspaceFs());
  let saves = 0;
  const off = onBrowserFileSaved(() => saves++);
  await fs.writeFile("p/a.md", "A");
  await fs.readText("p/a.md");
  await fs.stat("p/a.md");
  await fs.rename("p/a.md", "p/b.md");
  await fs.writeFile(".weaveforge/local/cache.json", "{}");
  await fs.remove("p/b.md");
  off();
  await fs.writeFile("p/c.md", "C");
  assert.equal(saves, 3);
});

test("a sync asked for while one runs joins it, so the clone is made once", async () => {
  await connect();
  const { remote, fs, sync } = setup({ "p/a.md": "A" });
  let heads = 0;
  const head = remote.head.bind(remote);
  remote.head = () => (heads++, head());
  const first = sync.sync();
  const second = sync.sync();
  assert.equal(first, second);
  await first;
  const alone = heads;
  await sync.sync();
  assert.ok(heads > alone, "a later sync runs again");
  assert.equal(await fs.readText("p/a.md"), "A");
});
