/**
 * The web app's GitHub sign-in: the device flow over the relay, then the
 * account's private repo, made or reused.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CANCELLED,
  ensureGithubRepo,
  githubAppInstalledForAll,
  type GithubDeviceDeps,
  type GithubPoll,
  githubLogin,
  refreshGithubToken,
  requestDeviceCode,
  UNREACHABLE,
  waitForGithubToken,
} from "../infrastructure/github-device";

interface Call {
  url: string;
  method: string;
  body: unknown;
  auth: string | null;
}

/** A fetch that answers each call from `reply` and records it. */
function fakeFetch(reply: (call: Call) => { status: number; body: unknown } | "offline") {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body as string) : undefined,
      auth: headers.authorization ?? null,
    };
    calls.push(call);
    const answer = reply(call);
    if (answer === "offline") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as typeof fetch;
  return { fetcher, calls };
}

/** Reads the fake token route's body: `{poll: GithubPoll}`. */
const readPoll = (body: string): GithubPoll => (JSON.parse(body) as { poll: GithubPoll }).poll;

function deps(fetcher: typeof fetch, slept: number[] = []): GithubDeviceDeps {
  return {
    fetch: fetcher,
    relay: (path) => `https://relay.test${path}`,
    readPoll,
    sleep: async (ms, signal) => {
      slept.push(ms);
      if (signal.aborted) throw new Error("aborted");
    },
  };
}

const CODE = { deviceCode: "dc", userCode: "ABCD-1234", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 };

test("the code comes from the relay, without a client id or secret from the page", async () => {
  const { fetcher, calls } = fakeFetch(() => ({
    status: 200,
    body: { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 899, interval: 7 },
  }));
  const code = await requestDeviceCode(deps(fetcher));
  assert.deepEqual(code, { ...CODE, expiresIn: 899, interval: 7 });
  assert.equal(calls[0]!.url, "https://relay.test/api/github/device/code");
  assert.equal(calls[0]!.method, "POST");
  assert.deepEqual(calls[0]!.body, { app: true }, "asks the relay for the GitHub App");
});

test("a refused or unreachable code request says why", async () => {
  const refused = fakeFetch(() => ({ status: 400, body: { error: "unauthorized_client", error_description: "Device flow off" } }));
  await assert.rejects(requestDeviceCode(deps(refused.fetcher)), /GitHub refused the sign-in: Device flow off/);
  const offline = fakeFetch(() => "offline");
  await assert.rejects(requestDeviceCode(deps(offline.fetcher)), { message: UNREACHABLE });
  const garbled = fakeFetch(() => ({ status: 502, body: null }));
  await assert.rejects(requestDeviceCode(deps(garbled.fetcher)), { message: UNREACHABLE });
});

test("polls at the interval, slows down when told, and returns the token", async () => {
  const polls: GithubPoll[] = [{ kind: "pending" }, { kind: "slowDown" }, { kind: "pending" }, { kind: "token", token: "gho_x" }];
  const { fetcher, calls } = fakeFetch(() => ({ status: 200, body: { poll: polls.shift() } }));
  const slept: number[] = [];
  const got = await waitForGithubToken(CODE, deps(fetcher, slept), new AbortController().signal);
  assert.deepEqual(got, { token: "gho_x", sealedRefresh: null, installUrl: null });
  assert.deepEqual(slept, [5000, 5000, 10000, 10000]);
  assert.ok(calls.every((c) => c.url === "https://relay.test/api/github/device/token"));
  assert.deepEqual(calls[0]!.body, { device_code: "dc", app: true });
});

test("with the GitHub App the relay's sealed refresh token and install page come with the token", async () => {
  const install = "https://github.com/apps/weaveforge/installations/new";
  const { fetcher } = fakeFetch(() => ({
    status: 200,
    body: { poll: { kind: "token", token: "ghu_a" }, sealed_refresh: "sealed1", install_url: install },
  }));
  const got = await waitForGithubToken(CODE, deps(fetcher), new AbortController().signal);
  assert.deepEqual(got, { token: "ghu_a", sealedRefresh: "sealed1", installUrl: install });
});

test("a sealed refresh token is swapped at the relay for a new token and a new seal", async () => {
  const { fetcher, calls } = fakeFetch(() => ({ status: 200, body: { access_token: "ghu_b", sealed_refresh: "sealed2", expires_in: 28800 } }));
  assert.deepEqual(await refreshGithubToken(deps(fetcher), "sealed1"), { token: "ghu_b", sealedRefresh: "sealed2" });
  assert.equal(calls[0]!.url, "https://relay.test/api/github/token/refresh");
  assert.equal(calls[0]!.method, "POST");
  assert.deepEqual(calls[0]!.body, { sealed_refresh: "sealed1" });
});

test("a refused or unconfigured refresh is null; an unreachable one says so", async () => {
  const refused = fakeFetch(() => ({ status: 401, body: { error: "bad_refresh_token" } }));
  assert.equal(await refreshGithubToken(deps(refused.fetcher), "s"), null);
  const off = fakeFetch(() => ({ status: 404, body: { error: "refresh_not_configured" } }));
  assert.equal(await refreshGithubToken(deps(off.fetcher), "s"), null);
  const offline = fakeFetch(() => "offline");
  await assert.rejects(refreshGithubToken(deps(offline.fetcher), "s"), { message: UNREACHABLE });
  const broken = fakeFetch(() => ({ status: 502, body: null }));
  await assert.rejects(refreshGithubToken(deps(broken.fetcher), "s"), { message: UNREACHABLE });
});

test("the app counts as installed only on the account itself, for every repository", async () => {
  const answer = (installations: unknown[]) => fakeFetch(() => ({ status: 200, body: { total_count: installations.length, installations } }));
  const all = answer([{ account: { login: "Octo" }, repository_selection: "all" }]);
  assert.equal(await githubAppInstalledForAll(all.fetcher, "t", "octo"), true);
  assert.equal(all.calls[0]!.url, "https://api.github.com/user/installations");
  assert.equal(all.calls[0]!.auth, "Bearer t");
  const some = answer([{ account: { login: "octo" }, repository_selection: "selected" }]);
  assert.equal(await githubAppInstalledForAll(some.fetcher, "t", "octo"), false);
  const org = answer([{ account: { login: "acme" }, repository_selection: "all" }]);
  assert.equal(await githubAppInstalledForAll(org.fetcher, "t", "octo"), false);
  const refused = fakeFetch(() => ({ status: 403, body: null }));
  assert.equal(await githubAppInstalledForAll(refused.fetcher, "t", "octo"), false);
});

test("a refusal stops the wait with its reason", async () => {
  const { fetcher } = fakeFetch(() => ({ status: 200, body: { poll: { kind: "failed", reason: "GitHub sign-in was declined." } } }));
  await assert.rejects(waitForGithubToken(CODE, deps(fetcher), new AbortController().signal), {
    message: "GitHub sign-in was declined.",
  });
});

test("cancelling stops the wait before the next poll", async () => {
  const { fetcher, calls } = fakeFetch(() => ({ status: 200, body: { poll: { kind: "pending" } } }));
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(waitForGithubToken(CODE, deps(fetcher), stop.signal), { message: CANCELLED });
  assert.equal(calls.length, 0);
});

test("the login is read with the token", async () => {
  const { fetcher, calls } = fakeFetch(() => ({ status: 200, body: { login: "octo" } }));
  assert.equal(await githubLogin(fetcher, "t"), "octo");
  assert.equal(calls[0]!.url, "https://api.github.com/user");
  assert.equal(calls[0]!.auth, "Bearer t");
  const refused = fakeFetch(() => ({ status: 401, body: { message: "Bad credentials" } }));
  await assert.rejects(githubLogin(refused.fetcher, "t"), /\(401\)/);
});

const repoBody = (priv: boolean, owner = "octo") => ({
  name: "weaveforge-thesis",
  full_name: `${owner}/weaveforge-thesis`,
  owner: { login: owner },
  private: priv,
  default_branch: "main",
});

test("a new private repo is made with a first commit to push onto", async () => {
  const { fetcher, calls } = fakeFetch(() => ({ status: 201, body: repoBody(true) }));
  const repo = await ensureGithubRepo(fetcher, "t", "octo", "weaveforge-thesis");
  assert.deepEqual(repo, { owner: "octo", name: "weaveforge-thesis", fullName: "octo/weaveforge-thesis", branch: "main", created: true });
  assert.equal(calls[0]!.url, "https://api.github.com/user/repos");
  assert.deepEqual(calls[0]!.body, { name: "weaveforge-thesis", private: true, description: "WeaveForge workspace", auto_init: true });
});

test("a taken name is reused only when it is the account's own private repo", async () => {
  const own = fakeFetch((c) => (c.method === "POST" ? { status: 422, body: {} } : { status: 200, body: repoBody(true) }));
  const reused = await ensureGithubRepo(own.fetcher, "t", "Octo", "weaveforge-thesis");
  assert.equal(reused.created, false);
  assert.equal(own.calls[1]!.url, "https://api.github.com/repos/Octo/weaveforge-thesis");

  const pub = fakeFetch((c) => (c.method === "POST" ? { status: 422, body: {} } : { status: 200, body: repoBody(false) }));
  await assert.rejects(ensureGithubRepo(pub.fetcher, "t", "octo", "weaveforge-thesis"), /is public/);

  const theirs = fakeFetch((c) => (c.method === "POST" ? { status: 422, body: {} } : { status: 200, body: repoBody(true, "mallory") }));
  await assert.rejects(ensureGithubRepo(theirs.fetcher, "t", "octo", "weaveforge-thesis"), /not yours to use/);

  const other = fakeFetch(() => ({ status: 403, body: {} }));
  await assert.rejects(ensureGithubRepo(other.fetcher, "t", "octo", "weaveforge-thesis"), /would not make the repository \(403\)/);
});
