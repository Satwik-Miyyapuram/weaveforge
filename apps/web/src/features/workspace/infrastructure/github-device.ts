/**
 * GitHub sign-in for the web app: the OAuth device flow over the relay
 * (`apps/relay/server/src/github_device.rs`), since github.com sends no CORS
 * headers on its device endpoints. Then the account's login and its private
 * repo, made or reused as the desktop shell does (`apps/shell/src/github_connect.rs`).
 * Reading GitHub's poll reply and naming the repo are wf-core's
 * (`github_connect.rs`), shared with the shell.
 */
import type { GithubPoll } from "@weaveforge/wasm";

/** What GitHub hands out to start the flow. */
export interface GithubDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  /** Seconds the code stays valid. */
  expiresIn: number;
  /** Seconds between polls. */
  interval: number;
}

/** One poll, as wf-core `readGithubPoll` reads it; a refusal carries a reason fit to show. */
export type { GithubPoll };

export interface GithubDeviceDeps {
  fetch: typeof fetch;
  /** A relay route's URL (`relayUrl`). */
  relay(path: string): string;
  /** wf-core `readGithubPoll`. */
  readPoll(body: string): GithubPoll;
  /** Resolves after `ms`, or rejects when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** Opens a GitHub page for the user (`window.open`). */
  open?(url: string): void;
}

/** What the sign-in hands back. The two extras come only when the relay runs the GitHub App. */
export interface GithubSignIn {
  token: string;
  /** The refresh token, sealed by the relay; only the relay can open it. */
  sealedRefresh: string | null;
  /** Where the user installs the app on their account. */
  installUrl: string | null;
}

export const UNREACHABLE = "Could not reach GitHub. Check the connection and try again.";
export const CANCELLED = "GitHub sign-in was cancelled.";
/** Seconds added to the poll interval on each `slow_down` (RFC 8628 §3.5). */
const SLOW_DOWN_STEP = 5;

async function post(deps: Pick<GithubDeviceDeps, "fetch" | "relay">, path: string, body: unknown): Promise<Response> {
  try {
    return await deps.fetch(deps.relay(path), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
}

/** Ask GitHub, through the relay, for the code the user types at `verificationUri`. */
export async function requestDeviceCode(deps: GithubDeviceDeps): Promise<GithubDeviceCode> {
  // `app: true` asks for the GitHub App (expiring tokens + refresh); the relay keeps
  // the OAuth App for callers that do not ask, such as builds with no install step.
  const response = await post(deps, "/api/github/device/code", { app: true });
  const reply = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (key: string) => (typeof reply?.[key] === "string" ? (reply[key] as string) : null);
  const deviceCode = text("device_code");
  const userCode = text("user_code");
  const verificationUri = text("verification_uri");
  if (!response.ok || !deviceCode || !userCode || !verificationUri) {
    const why = text("error_description") ?? text("error");
    throw new Error(why ? `GitHub refused the sign-in: ${why}` : UNREACHABLE);
  }
  const interval = typeof reply?.interval === "number" && reply.interval > 0 ? reply.interval : 5;
  const expiresIn = typeof reply?.expires_in === "number" ? reply.expires_in : 900;
  return { deviceCode, userCode, verificationUri, expiresIn, interval };
}

/** The string at `key` of a JSON body, or null. */
function field(body: string, key: string): string | null {
  try {
    const value = (JSON.parse(body) as Record<string, unknown> | null)?.[key];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Poll until the code is entered, refused or out of time; resolves with the
 * access token. Rejects with a reason fit to show, or `CANCELLED` on abort.
 */
export async function waitForGithubToken(
  code: GithubDeviceCode,
  deps: GithubDeviceDeps,
  signal: AbortSignal,
): Promise<GithubSignIn> {
  let interval = Math.max(1, code.interval);
  for (;;) {
    try {
      await deps.sleep(interval * 1000, signal);
    } catch {
      throw new Error(CANCELLED);
    }
    if (signal.aborted) throw new Error(CANCELLED);
    const response = await post(deps, "/api/github/device/token", { device_code: code.deviceCode, app: true });
    const body = await response.text().catch(() => "");
    const poll = deps.readPoll(body);
    if (poll.kind === "token") {
      return { token: poll.token, sealedRefresh: field(body, "sealed_refresh"), installUrl: field(body, "install_url") };
    }
    if (poll.kind === "failed") throw new Error(poll.reason);
    if (poll.kind === "slowDown") interval += SLOW_DOWN_STEP;
  }
}

/**
 * Swap a sealed refresh token at the relay for a fresh access token and the
 * next seal (GitHub rotates refresh tokens). Null when the relay or GitHub
 * refuses it, or the relay has no GitHub App; rejects `UNREACHABLE` otherwise.
 */
export async function refreshGithubToken(
  deps: Pick<GithubDeviceDeps, "fetch" | "relay">,
  sealed: string,
): Promise<{ token: string; sealedRefresh: string } | null> {
  const response = await post(deps, "/api/github/token/refresh", { sealed_refresh: sealed });
  const body = await response.text().catch(() => "");
  const token = field(body, "access_token");
  const sealedRefresh = field(body, "sealed_refresh");
  if (response.ok && token && sealedRefresh) return { token, sealedRefresh };
  if (response.status === 401 || response.status === 404) return null;
  throw new Error(UNREACHABLE);
}

/** A repo the workspace can push to. */
export interface GithubRepo {
  owner: string;
  name: string;
  /** owner/name */
  fullName: string;
  /** The default branch the clone follows. */
  branch: string;
  /** False when it already existed. */
  created: boolean;
}

const API = "https://api.github.com";

async function api(
  fetcher: typeof fetch,
  token: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await fetcher(`${API}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
}

/** The signed-in account's login. */
export async function githubLogin(fetcher: typeof fetch, token: string): Promise<string> {
  const { status, body } = await api(fetcher, token, "/user");
  if (status === 200 && typeof body?.login === "string") return body.login;
  throw new Error(`GitHub would not say who signed in (${status}).`);
}

/**
 * Whether the GitHub App is installed on `login`'s own account for every
 * repository: its user token reaches only repos the app is installed on, and
 * it must make or find the workspace repo.
 */
export async function githubAppInstalledForAll(fetcher: typeof fetch, token: string, login: string): Promise<boolean> {
  const { status, body } = await api(fetcher, token, "/user/installations");
  if (status !== 200 || !Array.isArray(body?.installations)) return false;
  return (body.installations as Record<string, unknown>[]).some((installation) => {
    const account = (installation.account as { login?: unknown } | undefined)?.login;
    return (
      typeof account === "string" &&
      account.toLowerCase() === login.toLowerCase() &&
      installation.repository_selection === "all"
    );
  });
}

function readRepo(body: Record<string, unknown> | null, created: boolean): GithubRepo {
  const owner = (body?.owner as { login?: unknown } | undefined)?.login;
  const { name, full_name: fullName, default_branch: branch } = body ?? {};
  if (typeof owner !== "string" || typeof name !== "string" || typeof fullName !== "string") {
    throw new Error(UNREACHABLE);
  }
  return { owner, name, fullName, branch: typeof branch === "string" ? branch : "main", created };
}

/**
 * The account's most recently pushed private WeaveForge repo (`<login>-weaveforge`,
 * or the older `weaveforge-*`), such as the one the desktop made, or null when it has none.
 */
export async function newestWorkspaceRepo(fetcher: typeof fetch, token: string): Promise<GithubRepo | null> {
  const { status, body } = await api(
    fetcher,
    token,
    "/user/repos?affiliation=owner&visibility=private&sort=pushed&per_page=100",
  );
  if (status !== 200 || !Array.isArray(body)) throw new Error(`GitHub would not list the repositories (${status}).`);
  const found = (body as Record<string, unknown>[]).find(
    (repo) => repo.private === true && typeof repo.name === "string" && (repo.name.startsWith("weaveforge-") || repo.name.endsWith("-weaveforge")),
  );
  return found ? readRepo(found, false) : null;
}

/**
 * Make the private repo `name` (with a first commit, so it has a branch to
 * push onto), or reuse it when `login` already owns a private repo by that name.
 */
export async function ensureGithubRepo(
  fetcher: typeof fetch,
  token: string,
  login: string,
  name: string,
): Promise<GithubRepo> {
  const made = await api(fetcher, token, "/user/repos", {
    method: "POST",
    body: { name, private: true, description: "WeaveForge workspace", auto_init: true },
  });
  if (made.status === 201) return readRepo(made.body, true);
  if (made.status !== 422) throw new Error(`GitHub would not make the repository (${made.status}).`);
  // 422: the name is taken. Reuse it only when it is this account's own private repo.
  const found = await api(fetcher, token, `/repos/${encodeURIComponent(login)}/${encodeURIComponent(name)}`);
  const owner = (found.body?.owner as { login?: unknown } | undefined)?.login;
  if (found.status !== 200 || typeof owner !== "string" || owner.toLowerCase() !== login.toLowerCase()) {
    throw new Error(`A repository named ${name} exists but is not yours to use.`);
  }
  if (found.body?.private !== true) {
    throw new Error(`${login}/${name} is public. Make it private on GitHub, or delete it, then try again.`);
  }
  return readRepo(found.body, false);
}
