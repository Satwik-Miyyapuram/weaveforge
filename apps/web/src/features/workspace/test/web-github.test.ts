/**
 * GitHub sign-in in the browser, where there is no shell: the device flow over
 * the relay, then the account's newest WeaveForge repo (the one the desktop
 * made), or a new private one. The repo is remembered; the token is not.
 */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { GithubDeviceDeps } from "../infrastructure/github-device";
import {
  cancelWebGithubConnect,
  finishWebGithubConnect,
  forgetWebGithubToken,
  onWebGithubChange,
  startWebGithubConnect,
  WEB_GITHUB_REPO_KEY,
  webGithubRepo,
  webGithubToken,
} from "../application/web-github";

const g = globalThis as { window?: unknown };
let store: Record<string, string>;

beforeEach(() => {
  store = {};
  g.window = {
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => void (store[k] = v),
      removeItem: (k: string) => void delete store[k],
    },
  };
});

const REPO = (name: string, pushed: string) => ({
  name,
  full_name: `octo/${name}`,
  private: true,
  owner: { login: "octo" },
  default_branch: "main",
  pushed_at: pushed,
});

/** Deps whose fetch answers from `routes` (keyed "METHOD path") and records every call. */
function deps(routes: Record<string, { status: number; body: unknown }>, poll: () => unknown = () => ({ kind: "token", token: "gho_x" })) {
  const calls: string[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = url.replace("https://api.github.com", "").replace("relay:", "");
    const key = `${init?.method ?? "GET"} ${path}`;
    calls.push(key);
    const hit = routes[key];
    if (!hit) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(hit.body), { status: hit.status });
  }) as typeof fetch;
  const d: GithubDeviceDeps = {
    fetch: fetcher,
    relay: (p) => `relay:${p}`,
    readPoll: poll as GithubDeviceDeps["readPoll"],
    sleep: (_ms, signal) => (signal.aborted ? Promise.reject(new Error("aborted")) : Promise.resolve()),
  };
  return { d, calls };
}

const CODE = {
  status: 200,
  body: { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 1 },
};
const USER = { status: 200, body: { login: "octo" } };
const LIST = "GET /user/repos?affiliation=owner&visibility=private&sort=pushed&per_page=100";

test("start hands back the code to type, without the device code", async () => {
  const { d } = deps({ "POST /api/github/device/code": CODE });
  const code = await startWebGithubConnect(d);
  assert.deepEqual(code, { userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresIn: 900 });
});

test("finish reuses the newest private weaveforge-* repo and remembers it, not the token", async () => {
  const { d, calls } = deps({
    "POST /api/github/device/code": CODE,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("dotfiles", "2026-12-02"), REPO("weaveforge-thesis", "2026-12-01"), REPO("weaveforge-old", "2026-01-01")] },
  });
  await startWebGithubConnect(d);
  const done = await finishWebGithubConnect(d);
  assert.deepEqual(done, {
    login: "octo",
    repo: "octo/weaveforge-thesis",
    url: "https://github.com/octo/weaveforge-thesis.git",
    branch: "main",
    created: false,
  });
  assert.ok(!calls.includes("POST /user/repos"), "no new repo when one exists");
  assert.deepEqual(webGithubRepo(), {
    login: "octo",
    repo: "octo/weaveforge-thesis",
    url: "https://github.com/octo/weaveforge-thesis.git",
    branch: "main",
  });
  assert.ok(!JSON.stringify(store).includes("gho_x"), "token never stored");
  assert.equal(webGithubToken(), "gho_x");
});

test("finish makes weaveforge-workspace when the account has no WeaveForge repo", async () => {
  const { d, calls } = deps({
    "POST /api/github/device/code": CODE,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("dotfiles", "2026-12-02")] },
    "POST /user/repos": { status: 201, body: REPO("weaveforge-workspace", "2026-12-03") },
  });
  await startWebGithubConnect(d);
  const done = await finishWebGithubConnect(d);
  assert.equal(done.repo, "octo/weaveforge-workspace");
  assert.equal(done.created, true);
  assert.ok(calls.includes("POST /user/repos"));
});

test("finish without a start rejects", async () => {
  cancelWebGithubConnect();
  const { d } = deps({});
  await assert.rejects(finishWebGithubConnect(d), /Connect GitHub/);
});

test("cancel stops the wait and nothing is remembered", async () => {
  const { d } = deps({ "POST /api/github/device/code": CODE }, () => ({ kind: "pending" }));
  await startWebGithubConnect(d);
  const wait = finishWebGithubConnect(d);
  cancelWebGithubConnect();
  await assert.rejects(wait, /cancelled/);
  assert.equal(store[WEB_GITHUB_REPO_KEY], undefined);
});

test("a refusal from GitHub is shown as its reason", async () => {
  const { d } = deps({ "POST /api/github/device/code": CODE }, () => ({ kind: "failed", reason: "GitHub refused the sign-in: expired" }));
  await startWebGithubConnect(d);
  await assert.rejects(finishWebGithubConnect(d), /expired/);
});

test("connect and a refused token are announced; forgetting keeps the repo", async () => {
  const { d } = deps({
    "POST /api/github/device/code": CODE,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("weaveforge-thesis", "2026-12-01")] },
  });
  let heard = 0;
  const off = onWebGithubChange(() => heard++);
  await startWebGithubConnect(d);
  await finishWebGithubConnect(d);
  assert.equal(heard, 1);
  forgetWebGithubToken();
  assert.equal(heard, 2);
  assert.equal(webGithubToken(), null);
  assert.equal(webGithubRepo()?.repo, "octo/weaveforge-thesis");
  off();
  forgetWebGithubToken();
  assert.equal(heard, 2);
});
