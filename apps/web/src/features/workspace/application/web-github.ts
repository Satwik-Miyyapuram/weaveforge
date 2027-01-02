/**
 * GitHub sign-in in a browser, where no shell does it: the device flow over
 * the relay, then the repo the user named, else the account's newest private
 * WeaveForge repo (the one the desktop made), else a new `<login>-weaveforge`. The repo is remembered
 * in this browser; the token stays in memory only and goes on reload. When
 * the relay runs the GitHub App, its refresh token, sealed by the relay, is
 * kept too, and a reload or an expired token swaps it for a new token.
 */
import type { DesktopGithubCode, DesktopGithubConnected } from "@/lib/desktop/desktop-bridge";
import { relayUrl } from "@/lib/parts";
import { loadCore } from "@/lib/rust-core";
import { readStoredJson, removeStored, writeStoredJson } from "@/lib/safe-storage";
import {
  CANCELLED,
  ensureGithubRepo,
  githubAppInstalledForAll,
  type GithubDeviceCode,
  type GithubDeviceDeps,
  githubLogin,
  newestWorkspaceRepo,
  refreshGithubToken,
  requestDeviceCode,
  waitForGithubToken,
} from "../infrastructure/github-device";

/** The repo this browser connected to, as `webGithubRepo` returns it. */
export const WEB_GITHUB_REPO_KEY = "weaveforge.webGithubRepo";
/** The relay-sealed refresh token: `{sealedRefresh}`. */
export const WEB_GITHUB_SESSION_KEY = "weaveforge.webGithubSession";
/** Seconds between checks while the user installs the GitHub App. */
const INSTALL_POLL = 5;

export type WebGithubRepo = Omit<DesktopGithubConnected, "created"> & {
  /** The default branch; repos remembered before it was kept follow "main". */
  branch?: string;
};

let pending: { code: GithubDeviceCode; abort: AbortController } | null = null;
let token: string | null = null;
let refreshing: Promise<string | null> | null = null;
const listeners = new Set<() => void>();
let installing: string | null = null;
const installListeners = new Set<(url: string | null) => void>();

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
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    open: (url) => void window.open(url, "_blank", "noopener"),
  };
}

const storedSeal = (): string | null => {
  const seal = readStoredJson<{ sealedRefresh?: unknown } | null>(WEB_GITHUB_SESSION_KEY, null)?.sealedRefresh;
  return typeof seal === "string" ? seal : null;
};

/** Ask GitHub for the code the user types at `verificationUri`. */
export async function startWebGithubConnect(deps?: GithubDeviceDeps): Promise<DesktopGithubCode> {
  cancelWebGithubConnect();
  const code = await requestDeviceCode(deps ?? (await defaultDeps()));
  pending = { code, abort: new AbortController() };
  return { userCode: code.userCode, verificationUri: code.verificationUri, expiresIn: code.expiresIn };
}

/**
 * Wait for the code to be entered, then pick or make the repo and remember it:
 * `name` when the user typed one, else as the module comment says.
 */
export async function finishWebGithubConnect(
  deps?: GithubDeviceDeps,
  name: string | null = null,
): Promise<DesktopGithubConnected> {
  const mine = pending;
  if (!mine) throw new Error("Press Connect GitHub first.");
  const d = deps ?? (await defaultDeps());
  const { token: got, sealedRefresh: seal, installUrl } = await waitForGithubToken(mine.code, d, mine.abort.signal);
  const login = await githubLogin(d.fetch, got);
  if (installUrl) await waitForInstall(d, got, login, installUrl, mine.abort.signal);
  const { githubRepoName } = await loadCore();
  const typed = name?.trim() ? githubRepoName(name, login) : null;
  const repo =
    (typed ? null : await newestWorkspaceRepo(d.fetch, got)) ??
    (await ensureGithubRepo(d.fetch, got, login, typed ?? githubRepoName(null, login)));
  if (pending === mine) pending = null;
  token = got;
  if (seal) writeStoredJson(WEB_GITHUB_SESSION_KEY, { sealedRefresh: seal });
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

/**
 * The GitHub App's token reaches only repos the app is installed on: until it
 * is installed for all of `login`'s repos, open the install page and wait.
 */
async function waitForInstall(
  d: GithubDeviceDeps,
  got: string,
  login: string,
  installUrl: string,
  signal: AbortSignal,
): Promise<void> {
  let opened = false;
  try {
    while (!(await githubAppInstalledForAll(d.fetch, got, login))) {
      // A popup blocker may stop this open, so the card also links to the page.
      if (!opened) {
        d.open?.(installUrl);
        setInstallUrl(installUrl);
        opened = true;
      }
      try {
        await d.sleep(INSTALL_POLL * 1000, signal);
      } catch {
        throw new Error(CANCELLED);
      }
      if (signal.aborted) throw new Error(CANCELLED);
    }
  } finally {
    if (opened) setInstallUrl(null);
  }
}

function setInstallUrl(url: string | null): void {
  installing = url;
  for (const listener of [...installListeners]) listener(url);
}

/** The GitHub App's install page while finish waits for it, else null. */
export function webGithubInstallUrl(): string | null {
  return installing;
}

/** Called with the install page when the wait for it starts, and null when it ends. Answers the unsubscribe. */
export function onWebGithubInstall(listener: (url: string | null) => void): () => void {
  installListeners.add(listener);
  return () => void installListeners.delete(listener);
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

/** Signed in to GitHub in this browser: a token in memory, or a kept refresh token to get one. */
export function webGithubSignedIn(): boolean {
  return token !== null || storedSeal() !== null;
}

/**
 * Swap the kept refresh token for a new token. Callers at the same time share
 * one swap. A refused swap is retried once when another tab has just rotated
 * the seal; otherwise this browser is signed out and it answers null.
 * Rejects when the relay cannot be reached, keeping the seal.
 */
export function refreshWebGithubToken(deps?: Pick<GithubDeviceDeps, "fetch" | "relay">): Promise<string | null> {
  refreshing ??= (async () => {
    const d = deps ?? { fetch: (...args: Parameters<typeof fetch>) => fetch(...args), relay: relayUrl };
    let seal = storedSeal();
    for (let tries = 0; seal && tries < 2; tries++) {
      const got = await refreshGithubToken(d, seal);
      if (got) {
        writeStoredJson(WEB_GITHUB_SESSION_KEY, { sealedRefresh: got.sealedRefresh });
        token = got.token;
        return got.token;
      }
      const now = storedSeal();
      if (now === seal) break;
      seal = now;
    }
    if (storedSeal() !== null) forgetWebGithubToken();
    return null;
  })().finally(() => (refreshing = null));
  return refreshing;
}

/** GitHub refused the token: drop it and its refresh token, so the app asks for a new sign-in. The repo stays remembered. */
export function forgetWebGithubToken(): void {
  token = null;
  removeStored(WEB_GITHUB_SESSION_KEY);
  announce();
}

/** Called after Connect GitHub and after the token is dropped. Answers the unsubscribe. */
export function onWebGithubChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
