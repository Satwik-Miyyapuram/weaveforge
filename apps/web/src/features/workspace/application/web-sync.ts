/**
 * The browser's files live in the user's GitHub repo: OPFS holds a clone of
 * it (`WebClone`), pulled on open and every few minutes, pushed after saves.
 * This module runs that clone for the auto-sync engine and the GitHub gate.
 */
import type { IWorkspaceFs } from "@weaveforge/core";
import type { DesktopVaultSync } from "@/lib/desktop/desktop-bridge";
import { notifyEach } from "@/lib/parts";
import { createGithubRemote } from "../infrastructure/github-remote";
import {
  type GitRemote,
  WEB_CLONE_MANIFEST,
  WebClone,
} from "../infrastructure/opfs-clone";
import { BrowserWorkspaceFs } from "../infrastructure/parts";
import {
  forgetWebGithubToken,
  refreshWebGithubToken,
  type WebGithubRepo,
  webGithubRepo,
  webGithubSignedIn,
  webGithubToken,
} from "./web-github";
import { reportPulledChanges } from "./workspace-folder";

const savedListeners = new Set<() => void>();

/** Called after each browser save, rename or removal; auto-sync pushes it. */
export function onBrowserFileSaved(listener: () => void): () => void {
  savedListeners.add(listener);
  return () => void savedListeners.delete(listener);
}

/** `fs`, telling `onBrowserFileSaved` after each change. This device's own files (`.weaveforge/local/`) never sync. */
export function announcingFs(fs: IWorkspaceFs): IWorkspaceFs {
  const told = async <T>(
    paths: readonly string[],
    work: Promise<T>,
  ): Promise<T> => {
    const result = await work;
    if (paths.some((path) => !path.startsWith(".weaveforge/local/")))
      notifyEach(savedListeners, "browser-file-saved");
    return result;
  };
  const { writeTextIf, renameNew } = fs;
  return {
    readFile: (path) => fs.readFile(path),
    readText: (path) => fs.readText(path),
    list: (dir) => fs.list(dir),
    walk: (dir) => fs.walk(dir),
    stat: (path) => fs.stat(path),
    mkdirp: (path) => fs.mkdirp(path),
    writeFile: (path, data) => told([path], fs.writeFile(path, data)),
    remove: (path, options) => told([path], fs.remove(path, options)),
    rename: (from, to) => told([from, to], fs.rename(from, to)),
    ...(writeTextIf
      ? {
          writeTextIf: (path: string, text: string, expected: string | null) =>
            told([path], writeTextIf.call(fs, path, text, expected)),
        }
      : {}),
    ...(renameNew
      ? {
          renameNew: (from: string, to: string) =>
            told([from, to], renameNew.call(fs, from, to)),
        }
      : {}),
  };
}

export const WEB_RECONNECT_MESSAGE = "GitHub needs you to sign in again.";

export interface WebSyncDeps {
  fs(): Promise<IWorkspaceFs>;
  remote(repo: WebGithubRepo): GitRemote;
  /** Paths the sync wrote or removed, so open screens reload them. */
  report(paths: readonly string[]): void;
  now(): number;
}

export interface WebSync {
  /** The remote as auto-sync reads it. */
  remote(): Promise<{ url: string | null; hasToken: boolean }>;
  /** Clone on first run, pull, push, then fetch every file not here yet. */
  sync(): Promise<{
    pulled: DesktopVaultSync;
    pushed: DesktopVaultSync | null;
  }>;
}

/**
 * Runs a GitHub call with this tab's token, first swapping the kept refresh
 * token for one when there is none. A refused token is refreshed once and the
 * call retried; refused again, it is dropped, so the gate asks again.
 */
export async function withWebGithubToken(
  call: (token: string) => Promise<Response>,
  refresh: () => Promise<string | null> = () => refreshWebGithubToken(),
): Promise<Response> {
  const token = webGithubToken() ?? (await refresh());
  if (!token) throw new Error(WEB_RECONNECT_MESSAGE);
  let response = await call(token);
  if (response.status === 401) {
    const fresh = await refresh();
    if (fresh) response = await call(fresh);
  }
  if (response.status === 401) {
    forgetWebGithubToken();
    throw new Error(WEB_RECONNECT_MESSAGE);
  }
  return response;
}

function githubRemote(repo: WebGithubRepo): GitRemote {
  const [owner, name] = repo.repo.split("/") as [string, string];
  return createGithubRemote({
    owner,
    repo: name,
    branch: repo.branch ?? "main",
    fetch: (...args) => fetch(...args),
    withToken: withWebGithubToken,
  });
}

export function createWebSync(deps: WebSyncDeps): WebSync {
  let clone: { repo: string; clone: WebClone } | null = null;
  // The gate's first sync and auto-sync may ask together; one clone at a time.
  let running: ReturnType<WebSync["sync"]> | null = null;

  const cloneFor = async (repo: WebGithubRepo): Promise<WebClone> => {
    if (clone?.repo !== repo.repo) {
      const made = new WebClone(await deps.fs(), deps.remote(repo), {
        // Shared items travel over the relay, not the repo.
        isShared: () => false,
        leaseHeld: () => false,
        now: deps.now,
        lockName: repo.repo,
      });
      clone = { repo: repo.repo, clone: made };
    }
    return clone.clone;
  };

  return {
    async remote() {
      return {
        url: webGithubRepo()?.url ?? null,
        hasToken: webGithubSignedIn(),
      };
    },
    sync() {
      running ??= run().finally(() => (running = null));
      return running;
    },
  };

  async function run(): Promise<{
    pulled: DesktopVaultSync;
    pushed: DesktopVaultSync | null;
  }> {
    const repo = webGithubRepo();
    if (!repo) throw new Error("Connect GitHub first.");
    const fs = await deps.fs();
    const web = await cloneFor(repo);
    const changed: string[] = [];
    let conflicts = 0;
    if (!(await fs.stat(WEB_CLONE_MANIFEST))) {
      const first = await web.clone();
      changed.push(...first.changed);
      conflicts += first.conflicts.length;
    }
    const synced = await web.sync("WeaveForge web: save");
    changed.push(...synced.changed, ...(await web.fetchMissing()));
    conflicts += synced.conflicts.length;
    if (changed.length > 0) deps.report([...new Set(changed)]);
    const url = repo.url;
    const pulled: DesktopVaultSync = {
      url,
      hasToken: true,
      pull:
        changed.length > 0 || conflicts > 0
          ? { kind: "merged", oid: "" }
          : { kind: "up-to-date" },
    };
    return {
      pulled,
      pushed: { url, hasToken: true, push: { kind: "pushed" } },
    };
  }
}

let shared: WebSync | null = null;

/** The browser's one sync, over the OPFS workspace. */
export function webSync(): WebSync {
  shared ??= createWebSync({
    fs: (() => {
      let opened: Promise<IWorkspaceFs> | null = null;
      return () => (opened ??= BrowserWorkspaceFs.openOpfs());
    })(),
    remote: githubRemote,
    report: reportPulledChanges,
    now: Date.now,
  });
  return shared;
}
