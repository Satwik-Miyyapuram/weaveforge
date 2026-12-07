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
  onWebGithubInstall,
  refreshWebGithubToken,
  startWebGithubConnect,
  WEB_GITHUB_REPO_KEY,
  WEB_GITHUB_SESSION_KEY,
  webGithubInstallUrl,
  webGithubRepo,
  webGithubSignedIn,
  webGithubToken,
} from "../application/web-github";

const g = globalThis as { window?: unknown };
let store: Record<string, string>;

beforeEach(() => {
  forgetWebGithubToken();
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

type Reply = { status: number; body: unknown };

/** Deps whose fetch answers from `routes` (keyed "METHOD path") and records every call and JSON body. */
function deps(routes: Record<string, Reply | (() => Reply)>, poll: () => unknown = () => ({ kind: "token", token: "gho_x" })) {
  const calls: string[] = [];
  const opened: string[] = [];
  const sent: Record<string, unknown> = {};
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = url.replace("https://api.github.com", "").replace("relay:", "");
    const key = `${init?.method ?? "GET"} ${path}`;
    calls.push(key);
    if (typeof init?.body === "string") sent[key] = JSON.parse(init.body);
    const route = routes[key];
    const hit = typeof route === "function" ? route() : route;
    if (!hit) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(hit.body), { status: hit.status });
  }) as typeof fetch;
  const d: GithubDeviceDeps = {
    fetch: fetcher,
    relay: (p) => `relay:${p}`,
    readPoll: poll as GithubDeviceDeps["readPoll"],
    sleep: (_ms, signal) => (signal.aborted ? Promise.reject(new Error("aborted")) : Promise.resolve()),
    open: (url) => void opened.push(url),
  };
  return { d, calls, opened, sent };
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

test("finish makes <login>-weaveforge when the account has no WeaveForge repo", async () => {
  const { d, calls, sent } = deps({
    "POST /api/github/device/code": CODE,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("dotfiles", "2026-12-02")] },
    "POST /user/repos": { status: 201, body: REPO("octo-weaveforge", "2026-12-03") },
  });
  await startWebGithubConnect(d);
  const done = await finishWebGithubConnect(d);
  assert.equal(done.repo, "octo/octo-weaveforge");
  assert.equal(done.created, true);
  assert.equal((sent["POST /user/repos"] as { name: string }).name, "octo-weaveforge");
  assert.ok(calls.includes("POST /user/repos"));
});

test("finish reuses an existing <login>-weaveforge repo", async () => {
  const { d, calls } = deps({
    "POST /api/github/device/code": CODE,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("dotfiles", "2026-12-02"), REPO("octo-weaveforge", "2026-12-01")] },
  });
  await startWebGithubConnect(d);
  const done = await finishWebGithubConnect(d);
  assert.equal(done.repo, "octo/octo-weaveforge");
  assert.ok(!calls.includes("POST /user/repos"));
});

test("a typed name wins over a found repo and is made safe", async () => {
  const { d, calls, sent } = deps({
    "POST /api/github/device/code": CODE,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("weaveforge-thesis", "2026-12-01")] },
    "POST /user/repos": { status: 201, body: REPO("my-notes", "2026-12-03") },
  });
  await startWebGithubConnect(d);
  const done = await finishWebGithubConnect(d, "  My Notes! ");
  assert.equal((sent["POST /user/repos"] as { name: string }).name, "my-notes");
  assert.equal(done.repo, "octo/my-notes");
  assert.ok(!calls.includes(LIST), "a typed name does not look for another repo");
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

const INSTALL = "https://github.com/apps/weaveforge/installations/new";
const SEALED_TOKEN = { status: 200, body: { sealed_refresh: "sealed1", install_url: INSTALL } };
const INSTALLED = { status: 200, body: { installations: [{ account: { login: "octo" }, repository_selection: "all" }] } };

test("with the GitHub App, finish keeps the sealed refresh token in this browser, never the token", async () => {
  const { d, opened } = deps({
    "POST /api/github/device/code": CODE,
    "POST /api/github/device/token": SEALED_TOKEN,
    "GET /user/installations": INSTALLED,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("weaveforge-thesis", "2026-12-01")] },
  });
  await startWebGithubConnect(d);
  await finishWebGithubConnect(d);
  assert.equal(JSON.parse(store[WEB_GITHUB_SESSION_KEY]!).sealedRefresh, "sealed1");
  assert.ok(!JSON.stringify(store).includes("gho_x"), "token never stored");
  assert.deepEqual(opened, [], "already installed: no install page");
});

test("when the app cannot reach every repo yet, finish opens its install page and waits for it", async () => {
  const answers = [{ status: 200, body: { installations: [] } }, INSTALLED];
  const { d, opened, calls } = deps({
    "POST /api/github/device/code": CODE,
    "POST /api/github/device/token": SEALED_TOKEN,
    "GET /user/installations": () => answers.shift() ?? INSTALLED,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("weaveforge-thesis", "2026-12-01")] },
  });
  await startWebGithubConnect(d);
  await finishWebGithubConnect(d);
  assert.deepEqual(opened, [INSTALL]);
  assert.equal(calls.filter((c) => c === "GET /user/installations").length, 2);
  assert.ok(calls.indexOf(LIST) > calls.lastIndexOf("GET /user/installations"), "repos are read once installed");
});

test("while waiting for the install, its page is announced for a link, then cleared", async () => {
  const answers = [{ status: 200, body: { installations: [] } }, INSTALLED];
  const { d } = deps({
    "POST /api/github/device/code": CODE,
    "POST /api/github/device/token": SEALED_TOKEN,
    "GET /user/installations": () => answers.shift() ?? INSTALLED,
    "GET /user": USER,
    [LIST]: { status: 200, body: [REPO("weaveforge-thesis", "2026-12-01")] },
  });
  const heard: (string | null)[] = [];
  const off = onWebGithubInstall((url) => heard.push(url));
  await startWebGithubConnect(d);
  await finishWebGithubConnect(d);
  off();
  assert.deepEqual(heard, [INSTALL, null]);
  assert.equal(webGithubInstallUrl(), null);
});

test("a cancelled install wait clears the link too", async () => {
  const { d } = deps({
    "POST /api/github/device/code": CODE,
    "POST /api/github/device/token": SEALED_TOKEN,
    "GET /user": USER,
    "GET /user/installations": () => {
      cancelWebGithubConnect();
      return { status: 200, body: { installations: [] } };
    },
  });
  await startWebGithubConnect(d);
  await assert.rejects(finishWebGithubConnect(d), /cancelled/);
  assert.equal(webGithubInstallUrl(), null);
});

test("cancel stops the wait for the install too", async () => {
  const { d } = deps({
    "POST /api/github/device/code": CODE,
    "POST /api/github/device/token": SEALED_TOKEN,
    "GET /user": USER,
    "GET /user/installations": () => {
      cancelWebGithubConnect();
      return { status: 200, body: { installations: [] } };
    },
  });
  await startWebGithubConnect(d);
  await assert.rejects(finishWebGithubConnect(d), /cancelled/);
  assert.equal(store[WEB_GITHUB_SESSION_KEY], undefined);
});

test("a refresh swaps the sealed token once for everyone asking at the same time", async () => {
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  assert.equal(webGithubSignedIn(), true, "a session counts as signed in after a reload");
  const { d, calls } = deps({ "POST /api/github/token/refresh": { status: 200, body: { access_token: "ghu_b", sealed_refresh: "sealed2" } } });
  let heard = 0;
  const off = onWebGithubChange(() => heard++);
  const [a, b] = await Promise.all([refreshWebGithubToken(d), refreshWebGithubToken(d)]);
  off();
  assert.deepEqual([a, b], ["ghu_b", "ghu_b"]);
  assert.equal(calls.length, 1);
  assert.equal(webGithubToken(), "ghu_b");
  assert.equal(JSON.parse(store[WEB_GITHUB_SESSION_KEY]!).sealedRefresh, "sealed2");
  assert.equal(heard, 0, "a refresh changes nothing the gate shows");
});

test("a refused refresh tries the seal another tab just rotated, once", async () => {
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  const sent: string[] = [];
  const { d } = deps({
    "POST /api/github/token/refresh": () => {
      const seal = JSON.parse(store[WEB_GITHUB_SESSION_KEY]!).sealedRefresh as string;
      sent.push(seal);
      if (seal === "sealed1") {
        store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed2" });
        return { status: 401, body: { error: "bad_refresh_token" } };
      }
      return { status: 200, body: { access_token: "ghu_c", sealed_refresh: "sealed3" } };
    },
  });
  assert.equal(await refreshWebGithubToken(d), "ghu_c");
  assert.deepEqual(sent, ["sealed1", "sealed2"]);
});

test("a refused refresh with no newer seal signs this browser out; with no seal nothing is asked", async () => {
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  const { d, calls } = deps({ "POST /api/github/token/refresh": { status: 401, body: { error: "bad_refresh_token" } } });
  assert.equal(await refreshWebGithubToken(d), null);
  assert.equal(store[WEB_GITHUB_SESSION_KEY], undefined);
  assert.equal(webGithubSignedIn(), false);
  assert.equal(await refreshWebGithubToken(d), null);
  assert.equal(calls.length, 1);
});

test("an unreachable relay keeps the seal for the next try", async () => {
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  const { d } = deps({});
  d.fetch = (async () => {
    throw new TypeError("Failed to fetch");
  }) as typeof fetch;
  await assert.rejects(refreshWebGithubToken(d), /Could not reach GitHub/);
  assert.equal(JSON.parse(store[WEB_GITHUB_SESSION_KEY]!).sealedRefresh, "sealed1");
});

test("forgetting the token also drops the seal, so the app asks for a new sign-in", () => {
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  forgetWebGithubToken();
  assert.equal(store[WEB_GITHUB_SESSION_KEY], undefined);
  assert.equal(webGithubSignedIn(), false);
});
