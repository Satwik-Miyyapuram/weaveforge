/**
 * GitHub sign-in in a browser, where no shell does it: the device flow over
 * the relay, then the account's newest private `weaveforge-*` repo (the one
 * the desktop made), or a new `weaveforge-workspace`. The repo is remembered
 * in this browser; the token stays in memory only and goes on reload.
 */
import type { DesktopGithubCode, DesktopGithubConnected } from "@/lib/desktop/desktop-bridge";
import { relayUrl } from "@/lib/parts";
import { loadCore } from "@/lib/rust-core";
import { readStoredJson, writeStoredJson } from "@/lib/safe-storage";
import {
  ensureGithubRepo,
  type GithubDeviceCode,
  type GithubDeviceDeps,
  githubLogin,
  newestWorkspaceRepo,
  requestDeviceCode,
  waitForGithubToken,
} from "../infrastructure/github-device";

/** The repo this browser connected to, as `webGithubRepo` returns it. */
export const WEB_GITHUB_REPO_KEY = "weaveforge.webGithubRepo";

export type WebGithubRepo = Omit<DesktopGithubConnected, "created"> & {
  /** The default branch; repos remembered before it was kept follow "main". */
  branch?: string;
};

let pending: { code: GithubDeviceCode; abort: AbortController } | null = null;
let token: string | null = null;
const listeners = new Set<() => void>();

function announce(): void {
  for (const listener of [...listeners]) listener();
}

async function defaultDeps(): Promise<GithubDeviceDeps> {
  const core = await loadCore();
  return {
    fetch: (...args) => fetch(...args),
    relay: relayUrl,
    readPoll: (body) => core.readGithubPoll(body),
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new Error("aborted"));
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      }),
  };
}

/** Ask GitHub for the code the user types at `verificationUri`. */
export async function startWebGithubConnect(deps?: GithubDeviceDeps): Promise<DesktopGithubCode> {
  cancelWebGithubConnect();
  const code = await requestDeviceCode(deps ?? (await defaultDeps()));
  pending = { code, abort: new AbortController() };
  return { userCode: code.userCode, verificationUri: code.verificationUri, expiresIn: code.expiresIn };
}

/** Wait for the code to be entered, then pick or make the repo and remember it. */
export async function finishWebGithubConnect(deps?: GithubDeviceDeps): Promise<DesktopGithubConnected> {
  const mine = pending;
  if (!mine) throw new Error("Press Connect GitHub first.");
  const d = deps ?? (await defaultDeps());
  const got = await waitForGithubToken(mine.code, d, mine.abort.signal);
  const login = await githubLogin(d.fetch, got);
  const repo =
    (await newestWorkspaceRepo(d.fetch, got)) ?? (await ensureGithubRepo(d.fetch, got, login, "weaveforge-workspace"));
  if (pending === mine) pending = null;
  token = got;
  const saved: WebGithubRepo = {
    login,
    repo: repo.fullName,
    url: `https://github.com/${repo.fullName}.git`,
    branch: repo.branch,
  };
  writeStoredJson(WEB_GITHUB_REPO_KEY, saved);
  announce();
  return { ...saved, created: repo.created };
}

/** Stop waiting; the pending finish rejects as cancelled. */
export function cancelWebGithubConnect(): void {
  pending?.abort.abort();
  pending = null;
}

/** The repo this browser connected to, or null. */
export function webGithubRepo(): WebGithubRepo | null {
  return readStoredJson<WebGithubRepo | null>(WEB_GITHUB_REPO_KEY, null);
}

/** This tab's GitHub token, or null before Connect GitHub (or after a reload). */
export function webGithubToken(): string | null {
  return token;
}

/** GitHub refused the token: drop it, so the app asks for a new sign-in. The repo stays remembered. */
export function forgetWebGithubToken(): void {
  token = null;
  announce();
}

/** Called after Connect GitHub and after the token is dropped. Answers the unsubscribe. */
export function onWebGithubChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
