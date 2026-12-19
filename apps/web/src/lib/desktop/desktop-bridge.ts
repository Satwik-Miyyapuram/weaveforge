"use client";

/**
 * The whole contract between the desktop shell and the web build (`window.weaveforge`).
 * Each entry is something a browser cannot do, and each is a sandbox hole reviewed on both sides.
 */

import type { DesktopStorageArea, DesktopAppLog, DesktopPlanWidget, DesktopMenuGroup, DesktopInkHaptics, DesktopInkRequest, DesktopInkResult, DesktopOverleafSource } from "./desktop-bridge-types";

export type * from "./desktop-bridge-types";

export interface DesktopImage {
  /** The picture's bytes; an `ArrayBuffer` because it survives structured clone unambiguously. */
  bytes: ArrayBuffer;
  contentType: string;
  /** Where the redirects ended up. */
  url: string;
}

export interface DesktopBridge {
  /** Version of the desktop shell, so a mismatch can be reported rather than crash. */
  readonly version: string;
  /** The platform, for the few places a keyboard hint or the sign-in return differs. */
  readonly platform: "darwin" | "win32" | "linux" | "android" | "ios";

  /**
   * Reads a page's title without a server round trip or CORS. Uses the same address
   * guard as the API route, so the desktop is not a way around it.
   */
  fetchTitle(url: string): Promise<{ title: string; url: string }>;

  /** Downloads a picture, under the same guard and the same size cap. */
  fetchImage(url: string): Promise<DesktopImage>;

  /**
   * Listens for outside changes to the mirrored folder. Carries only the changed paths
   * (a rename is two, a delete one); the reader re-reads to tell them apart.
   */
  onVaultChange(cb: (paths: string[]) => void): () => void;

  /**
   * Calls back once, with the reason to show, when the watched folder is gone
   * (renamed, moved or unplugged) and outside changes stop arriving. Absent on
   * builds that cannot tell.
   */
  onVaultWatchLost?(cb: (reason: string) => void): () => void;

  /**
   * Calls back with the callback query string when a provider sign-in returns.
   * The sign-in runs in the real browser and redirects to the shell's loopback listener (RFC 8252).
   */
  onSignIn(cb: (query: string) => void): () => void;

  /**
   * Whether a sign-in redirect can reach the app. False when another program
   * holds the loopback port; the sign-in screen then asks the reader to paste
   * the address the browser was sent to. Absent on builds that cannot tell.
   */
  signInListening?(): Promise<boolean>;

  /**
   * Whether a newer desktop release exists, or null (up to date, offline, or run from source).
   * Asks about the window, whose version lives only in the shell.
   */
  checkUpdate(): Promise<DesktopUpdate | null>;

  /**
   * Keeps one of the shell's own settings (answerable before a session exists). Writing null forgets it.
   */
  writePreference(
    name: DesktopPreferenceName,
    value: DesktopPreferenceValue,
  ): Promise<void>;

  /**
   * The OS keychain, for the few credentials worth keeping. A browser keeps the AI key in memory only;
   * here the OS encrypts it per user account, so storing it is acceptable.
   * The main process refuses names not on its list; `write` rejects without a keychain backend and
   * never falls back to weaker storage (the credential then stays in memory for the session).
   */
  readSecret(name: DesktopSecretName): Promise<string | null>;
  writeSecret(name: DesktopSecretName, value: string): Promise<void>;
  clearSecret(name: DesktopSecretName): Promise<void>;

  /**
   * Attachment bytes as files in the app's data folder, one per `(bucket, path)`, named by hash.
   * Optional; no page code calls them.
   */
  readLocalFile?(bucket: string, path: string): Promise<Uint8Array | null>;
  writeLocalFile?(bucket: string, path: string, bytes: Uint8Array): Promise<void>;
  removeLocalFile?(bucket: string, path: string): Promise<void>;

  /**
   * The live workspace folder on disk, so an outside editor can open it while the app runs.
   * `chooseVaultRoot` always opens a dialog (the page names no path), and answers the folder
   * unchanged when dismissed.
   */
  chooseVaultRoot(): Promise<DesktopVaultRoot | null>;
  /**
   * Opens a folder dialog and answers with the chosen path, or null when dismissed. Read-only:
   * it does not switch the workspace folder, so the install gate can use it. Absent on shells
   * that predate it; the gate then fails closed.
   */
  pickFolder?(): Promise<string | null>;
  /**
   * Makes the folder the workspace folder for the next launch; the install gate calls it after
   * the folder's report verified. Absent or throwing: the gate still opens, the folder is not kept.
   */
  setVaultRoot?(path: string): Promise<void>;
  /** The folder currently in use, or null when none has been chosen. */
  vaultRoot(): Promise<DesktopVaultRoot | null>;
  /**
   * The remembered folder while none is in use (an unplugged drive), or null.
   * Absent on the Electron shell.
   */
  missingVaultRoot?(): Promise<string | null>;

  /** Try the remembered folder again; rejects with why it still cannot be used. */
  retryVaultRoot?(): Promise<DesktopVaultRoot | null>;
  /** Stop using, watching and remembering the folder; answers any warnings. The files stay. */
  forgetVaultRoot?(): Promise<readonly string[]>;
  /**
   * Whether the first-open "where should your workspace live?" question is due, and
   * the folder Skip would use. Absent on the Electron shell and in the browser.
   */
  workspaceSetup?(): Promise<DesktopWorkspaceSetup>;
  /**
   * Skip the first-open question: use `WeaveForge` in the reader's Documents folder
   * (created if missing). Answers the folder in use, or rejects with why it cannot be used.
   */
  skipWorkspaceFolder?(): Promise<DesktopVaultRoot | null>;
  /** Read one file, or null when it is not there yet. */
  readVaultFile(path: string): Promise<string | null>;
  writeVaultFile(path: string, contents: string): Promise<void>;
  /**
   * Write only while the file still says `expected` (null = still missing);
   * false = it changed since it was read. Absent on the Electron shell.
   */
  writeVaultFileIf?(path: string, contents: string, expected: string | null): Promise<boolean>;
  /** The same pair for bytes (PDFs), which must not pass through a text decode. */
  readVaultBytes(path: string): Promise<Uint8Array | null>;
  writeVaultBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** One level of a directory, `""` for the root. */
  listVaultFiles(path?: string): Promise<DesktopVaultEntry[]>;
  /** One entry, or null when it is not there. */
  statVaultFile(path: string): Promise<DesktopVaultEntry | null>;
  /** Remove one file the mirror owns. Never used on anything else. */
  removeVaultFile(path: string): Promise<void>;
  /** Move a file or folder to `.weaveforge/trash/<day>/`; absent on shells without it (Electron). */
  trashVaultFile?(path: string): Promise<void>;
  /** Write SDK inbox rows into the workspace; answers the row ids now on disk (experiments.md). */
  drainSdkInbox?(rows: unknown[]): Promise<{ acked: number[]; skipped: string[] }>;
  /** Move one file in one step, replacing a file already at `to` (the workspace port's rename). */
  renameVaultFile?(from: string, to: string): Promise<void>;
  /** Move one file in one step, never replacing one at `to`; answers whether it moved. */
  renameVaultFileNew?(from: string, to: string): Promise<boolean>;
  /**
   * Commit what the mirror wrote, if folder history is on. Answers with a reason when it declined
   * (switched off, or inside another repository) rather than throwing.
   */
  commitVault(): Promise<DesktopCommitResult>;
  /** The folder's own commits, newest first; empty when it has no repository of its own. */
  vaultLog(limit: number): Promise<DesktopCommit[]>;
  /** The commits that changed one folder file, newest first. Absent on older shells. */
  vaultFileLog?(path: string, limit: number): Promise<DesktopCommit[]>;
  /** One folder file's text at a commit; null when missing, too big or not text. Absent on older shells. */
  vaultReadAt?(oid: string, path: string): Promise<string | null>;
  /**
   * Sync the folder with the git remote set in Settings. The shell reads the
   * URL and token from its own stores; `settings` only reports them (the token
   * as `hasToken`). Rejects with a message fit to show. Absent on older shells.
   */
  vaultSync?(action: DesktopVaultSyncAction): Promise<DesktopVaultSync>;
  /**
   * One-click GitHub: ask GitHub for a device code to show. Absent on older shells.
   */
  githubConnectStart?(): Promise<DesktopGithubCode>;
  /**
   * Wait for the code to be entered on GitHub, then make (or reuse) private repo `weaveforge-<name>`,
   * keep the token in the keychain and set the remote. `name` null uses the folder's name.
   */
  githubConnectFinish?(name: string | null): Promise<DesktopGithubConnected>;
  /** Stop waiting for the code. */
  githubConnectCancel?(): Promise<void>;
  /**
   * Overleaf projects synced into folders of the vault over Overleaf's git
   * bridge. The shell keeps the links and reads the `overleaf-token` itself.
   * Rejects with a message fit to show. Absent on older shells.
   */
  overleafSync?(request: DesktopOverleafSyncRequest): Promise<DesktopOverleafSync>;
  /** Whether the local HTTP surface is listening, and on what. */
  localApiState(): Promise<DesktopLocalApi>;
  /**
   * Switch the local HTTP surface on or off. Tokens survive switching off;
   * the first switch-on issues one when there are none.
   */
  setLocalApi(enabled: boolean): Promise<DesktopLocalApi>;
  /**
   * Add a token without touching the others; refused past the cap of five.
   * The answer's `issued` carries the token, once; only its hash is kept.
   */
  createLocalApiToken(request: {
    name?: string;
    permissions: DesktopLocalApiPermission[];
    /** ISO time, or null for no expiry. */
    expiresAt: string | null;
  }): Promise<DesktopLocalApi>;
  /** Revoke one token; the rest keep working. */
  revokeLocalApiToken(id: string): Promise<DesktopLocalApi>;
  /** Issue (or reuse) the "AI clients" token, write ~/.weaveforge/mcp.json and the bridge, switch the server on. */
  connectMcp?(): Promise<DesktopLocalApi>;
  /** Revoke that token and delete the file. */
  disconnectMcp?(): Promise<DesktopLocalApi>;
  /** Hand the install link (Cursor, VS Code) or a .mcpb (Claude Desktop) to the OS; built in the shell. */
  openMcpClient?(client: "cursor" | "vscode" | "claude-desktop"): Promise<void>;
  /**
   * One read of the local Zotero API. The shell refuses any URL but `http://127.0.0.1:23119/api/...`;
   * exists because plain-HTTP loopback from this document is blocked as mixed content.
   */
  zoteroLocal(url: string): Promise<DesktopZoteroReply>;
  /**
   * Opens the Mattermost login page in a window; answers the session token, or null if closed. Optional.
   */
  mattermostSignIn?(serverUrl: string): Promise<string | null>;
  /**
   * Opens overleaf.com's login in a window; answers an Overleaf Workshop session id, or null if closed.
   * The session cookie stays in the shell. Optional.
   */
  overleafSignIn?(): Promise<string | null>;
  /** Sends one Mattermost post from the shell, where CORS does not apply. Optional. */
  mattermostPost?(req: { serverUrl: string; token: string; channelId: string; message: string }): Promise<{ status: number; body: string }>;
  /**
   * Answer the MCP server's ranking requests while this window is open. Null means "no opinion":
   * the server keeps its word-search order.
   */
  onSemanticRank(
    cb: (
      query: string,
      candidates: string[],
    ) => Promise<string[] | null> | string[] | null,
  ): () => void;
  /** Loads a sentence encoder natively, downloading missing files once. Desktop shell only. */
  embedLoad?(model: string): Promise<{ dimensions: number }>;
  /**
   * Embeds texts with `model`, which `embedLoad` loaded; vectors are unit length.
   * Rejects with an Error whose `code` is "NOT_LOADED" once the shell dropped it while idle.
   */
  embedTexts?(model: string, texts: string[], kind: "passage" | "query"): Promise<number[][]>;
  /** Drops `model` from the shell now instead of when it goes idle. */
  embedUnload?(model: string): Promise<void>;
  /** Model files downloading now, with bytes so far and in all (null when unknown). */
  modelDownloads?(): Promise<{ file: string; done: number; total: number | null }[]>;
  /** Stops every model download; each keeps what it has to resume next time. */
  cancelModelDownloads?(): Promise<void>;
  /** Model files ready so far, per model, while `embedLoad` runs; returns an unsubscribe. */
  onEmbedProgress?(listener: (loaded: number, total: number, model: string) => void): () => void;

  /**
   * The LaTeX source of one linked Overleaf project, cloned on this machine with the keychain's
   * `overleaf-token` (the page never sees it). Rejects without a kept token.
   */
  readOverleafProject(
    projectId: string,
    entryFile: string,
  ): Promise<DesktopOverleafSource>;

  /**
   * The OS handwriting recogniser (Windows `InkAnalyzer` via a stdio helper), where there is one.
   * Nothing leaves the machine. Browsers have no equivalent; the web build uses the in-worker model.
   */
  inkAvailable(): Promise<boolean>;
  inkRecognise(request: DesktopInkRequest): Promise<DesktopInkResult>;

  /**
   * Pen haptics (Surface Slim Pen 2), driven per sample. `inkHapticsAvailable` is the OS having the
   * API; whether the pen has an actuator is unknown until it touches. `inkHaptics` never answers.
   */
  inkHapticsAvailable(): Promise<boolean>;
  inkHaptics(message: DesktopInkHaptics): void;

  /**
   * Focus mode (`F11`) at the window level: hides menu and title bars and fills the screen. Optional.
   */
  setWindowFocus?(on: boolean): void;

  /**
   * True when the window has gone idle (no input for 30 s), false on the next input; the shell
   * then lowers WebView2's memory level. Optional.
   */
  setInputIdle?(idle: boolean): void;

  /**
   * Post one line to the shell's application log, and read it back. Written by the main process so
   * it outlives a dead page; neither call names a path. Optional: without them the page keeps its
   * in-memory console buffer.
   */
  reportAppLog?(entry: {
    level: "error" | "warn" | "info";
    source: string;
    message: string;
    detail?: string;
  }): void;
  readAppLog?(): Promise<DesktopAppLog>;
  /** Show the log file in the operating system's file browser. */
  revealAppLog?(): Promise<void>;
  /** How much space the app's own folders take on this computer. */
  storageUsage?(): Promise<DesktopStorageArea[]>;
  /** Empties one of those folders, by its id. */
  clearStorage?(id: string): Promise<void>;
  /** Removes the files an experiment saved on this computer, after it is deleted. */
  deleteLocalArtifacts?(experimentId: string): Promise<void>;

  /**
   * The window's menu, for the menu bar the page draws (Windows/Linux have no native title bar).
   * The menu stays in the shell so shortcuts always work; `menuModel` is `null` where the shell keeps
   * the native bar (macOS). Optional: without them the page draws no bar.
   */
  menuModel?(): Promise<DesktopMenuGroup[] | null>;
  invokeMenuItem?(id: string): Promise<void>;
  onMenuChange?(cb: () => void): () => void;

  /** Tint the system's window buttons to the page: two `#rrggbb` colours. */
  setTitleBarColors?(colors: { background: string; ink: string }): void;
  /** Whether the OS taskbar is in light mode. Optional: an installed shell may predate it. */
  osUsesLightTheme?(): Promise<boolean>;
  /** Set the window and taskbar icon to a base64 PNG. Optional, like the colours. */
  setWindowIcon?(pngBase64: string): void;
  /** The desktop plan widget: whether it is on, and the switch. Optional. */
  planWidgetState?(): Promise<DesktopPlanWidget>;
  setPlanWidget?(on: boolean): Promise<DesktopPlanWidget>;
  /** The theme's colours for the widget, each a `#rrggbb`, keyed as the widget's own CSS variables. */
  setPlanWidgetTheme?(palette: Record<string, string>): void;

  /**
   * One-click updates of the installed window. The shell checks on its own (after start, then every
   * six hours). `installDesktopUpdate` restarts the window, so its answer is only seen on failure.
   * Absent on older shells, which fall back to `checkUpdate`.
   */
  appUpdateStatus?(): Promise<DesktopAppUpdate>;
  appUpdateCheck?(): Promise<DesktopAppUpdate>;
  appUpdateInstall?(): Promise<DesktopAppUpdate>;
  /** Called on every state change the shell makes on its own; returns the way to stop listening. */
  onAppUpdate?(cb: (status: DesktopAppUpdate) => void): () => void;
}

/** Where the installed window stands with its own updates. Mirrors the shell's `AppUpdateStatus`. */
export type DesktopAppUpdatePhase =
  | "unsupported"
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "installing"
  | "failed";

export interface DesktopAppUpdate {
  phase: DesktopAppUpdatePhase;
  /** The version running now. */
  current: string;
  /** The release found, when there is one. */
  version: string | null;
  /** Download progress, 0 to 100, when the size is known. */
  percent: number | null;
  /** Why the last check or install failed, fit to show. */
  error: string | null;
  /** The offered release's notes ("What's new"), when it has any. */
  notes: string | null;
}

/** A local Zotero response, flattened for the wire. */
export interface DesktopZoteroReply {
  status: number;
  body: string;
  /** Only the headers the pager reads: total-results, backoff, retry-after. */
  headers: Record<string, string>;
}

export interface DesktopCommitResult {
  /** The commit made, or null when there was nothing to commit or it declined. */
  commit: DesktopCommit | null;
  /** Why nothing was committed, when that was a decision rather than a no-op. */
  reason?: string;
}

/** SDK routes, the Obsidian-style REST routes (read/write), MCP (read/leave drafts). */
export type DesktopLocalApiPermission = "experiments" | "rest:read" | "rest:write" | "mcp:read" | "mcp:suggest";

export interface DesktopLocalApiToken {
  id: string;
  name: string;
  /** First characters, to tell tokens apart; the rest is never shown again. */
  prefix: string;
  permissions: DesktopLocalApiPermission[];
  createdAt: string;
  expiresAt: string | null;
  /** Since this app started; absent when unused. */
  lastUsedAt?: string;
}

/** How AI clients reach the workspace: a stdio bridge run by the app binary as Node. */
export interface DesktopMcp {
  connected: boolean;
  /** The "AI clients" token, when connected. */
  tokenId?: string;
  /** Streamable HTTP endpoint, for clients that take a URL. */
  url: string;
  launch: { command: string; args: string[]; env: Record<string, string> };
  /** Client configs this start pointed at the app, and those it left alone. Absent when none. */
  rewrites?: { changed: { file: string; backup?: string }[]; skipped: string[] };
}

export interface DesktopLocalApi {
  enabled: boolean;
  /** Loopback only. Present whether or not it is currently listening. */
  url: string;
  /** Live tokens, at most five. Absent on older shells. */
  tokens?: DesktopLocalApiToken[];
  /** The token just created, on that one answer only. */
  issued?: { id: string; token: string };
  /** Settings → AI & MCP. Absent on older shells. */
  mcp?: DesktopMcp;
  /** Why it is not listening, when that was not the user's choice. */
  reason?: string;
}

/** The last three pull again after a conflict, settling each conflicted file the chosen way. */
export type DesktopVaultSyncAction =
  | "settings"
  | "status"
  | "connect"
  | "pull"
  | "push"
  | "keep-mine"
  | "take-remote"
  | "keep-both";

/** Mirrors `GitRemoteStatus`, `GitPullResult` and `GitPushResult` in `@weaveforge/core`. */
export interface DesktopVaultSync {
  url: string | null;
  hasToken: boolean;
  /** GitHub refused the token: sign in again. Absent on older shells. */
  needsReconnect?: boolean;
  status?: { url: string | null; branch: string; ahead: number; behind: number };
  pull?:
    | { kind: "up-to-date" }
    | { kind: "fast-forward"; oid: string }
    | { kind: "merged"; oid: string }
    | { kind: "conflict"; files: string[] };
  push?: { kind: "pushed" } | { kind: "up-to-date" } | { kind: "rejected"; reason: string };
}

/** Mirrors `GithubConnectStart` in the shell's `github_connect.rs`. */
export interface DesktopGithubCode {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
}

/** Mirrors `GithubConnected` in the shell's `github_connect.rs`. */
export interface DesktopGithubConnected {
  login: string;
  /** owner/name */
  repo: string;
  url: string;
  /** False when a private repo of that name already existed and is reused. */
  created: boolean;
}

export type DesktopOverleafSyncRequest =
  | { action: "list" }
  | { action: "link"; projectId: string; folder?: string }
  | { action: "unlink" | "status" | "pull" | "push"; projectId: string };

/** Mirrors `OverleafSyncReply` in the shell's `overleaf-sync.ts`. */
export interface DesktopOverleafSync {
  links: { projectId: string; folder: string }[];
  hasToken: boolean;
  status?: DesktopVaultSync["status"];
  pull?: DesktopVaultSync["pull"];
  push?: DesktopVaultSync["push"];
}

export interface DesktopCommit {
  oid: string;
  message: string;
  authoredAt: string;
  author: string;
}

/** The chosen workspace folder. */
export interface DesktopVaultRoot {
  path: string;
  /** Whether the folder already held a workspace when it was chosen. */
  state: "empty" | "existing";
  /** Problems that did not undo the pick, such as the folder not being watched. */
  warnings?: readonly string[];
}

/** One entry of a folder listing, flattened for the wire. */
export interface DesktopVaultEntry {
  path: string;
  kind: "file" | "dir";
  size: number;
  modifiedAt: string;
}

/**
 * The secrets the page may name. Mirrored in `apps/shell/src/secrets.rs`
 * (`PAGE_WRITABLE`), which also keeps `local-api-token` for the shell alone, and lets the page
 * write but never read back `overleaf-token` or `git-sync-token`.
 */
export type DesktopSecretName =
  | "ai-provider"
  | "overleaf-token"
  | "git-sync-token"
  | "device-secrets"
  | `device-secrets/${string}`;

/**
 * The shell preferences the page may write. Equal to `PAGE_WRITABLE` in
 * `apps/shell/src/prefs.rs`.
 */
export type DesktopPreferenceName = "vault-git" | "vault-git-remote";

/** What the first-open question needs from the shell. */
export interface DesktopWorkspaceSetup {
  /** Ask the reader where the workspace lives. */
  needed: boolean;
  /** Where Skip puts the workspace; null when the Documents folder is unknown. */
  defaultFolder: string | null;
}
export type DesktopPreferenceValue = string | boolean | null;

export interface DesktopUpdate {
  /** The newer version, as `0.6.0`. */
  version: string;
  /** Its release page, to be opened in the reader's real browser. */
  url: string;
}

declare global {
  interface Window {
    weaveforge?: DesktopBridge;
  }
}

/**
 * The bridge, or null in a browser. A function, not a value: a module-level read would run during
 * the server render, where `window` does not exist.
 */
export function desktop(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.weaveforge;
  // Checked by shape rather than by presence: a page in a browser can have
  // anything on `window`, and a half-initialised bridge should read as absent.
  if (!bridge || typeof bridge.fetchTitle !== "function") return null;
  return bridge;
}
