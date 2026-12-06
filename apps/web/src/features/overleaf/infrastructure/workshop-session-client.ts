/**
 * Browser-side calls to the Workshop session and projects routes. Pure: fetch and
 * the bearer header are injected. Every failure is a message, never a throw.
 * The cookie goes up once, on sign-in; only the opaque session id comes back.
 */

import { relayUrl } from "@/lib/parts";
import { readyCore } from "@/lib/rust-core";

export const WORKSHOP_SESSION_PATH = "/api/overleaf/workshop/session";
export const WORKSHOP_PROJECTS_PATH = "/api/overleaf/workshop/projects";
/** Prefix of a sealed session token (wf-core `SEALED_SESSION_PREFIX`). */
const SEALED_SESSION_PREFIX = "wst1.";

export interface WorkshopClientDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The app's bearer header for its own API routes (`@/lib/auth-headers`). Throws when signed out. */
  authHeaders: (extra?: HeadersInit) => Promise<HeadersInit>;
  /** True once the page is unloading: the browser aborts requests then, and there is nobody left to tell. */
  leaving?: () => boolean;
}

export interface WorkshopProject {
  id: string;
  name: string;
}

export type WorkshopSignInResult = { ok: true; sessionId: string } | { ok: false; message: string };

/** `expired` means the stored session id is no good any more and should be forgotten. */
export type WorkshopProjectsResult =
  | { ok: true; projects: WorkshopProject[] }
  | { ok: false; expired: boolean; message: string };

/** Verifies the Overleaf cookie server-side and returns its session id: a sealed token, or a stored-row UUID from older servers. */
export async function signInToWorkshop(deps: WorkshopClientDeps, cookies: string): Promise<WorkshopSignInResult> {
  const trimmed = cookies.trim();
  if (!trimmed) return { ok: false, message: "Paste your Overleaf session cookie first." };
  const res = await post(deps, relayUrl(WORKSHOP_SESSION_PATH), { cookies: trimmed });
  if (!res.ok) return { ok: false, message: res.message };
  const sessionId = (res.body as { sessionId?: unknown }).sessionId;
  if (typeof sessionId !== "string" || !readyCore().isWorkshopSessionId(sessionId)) {
    return { ok: false, message: "The server did not return an Overleaf session." };
  }
  return { ok: true, sessionId };
}

/** Lists the user's Overleaf projects for a stored session, sorted by name. */
export async function listWorkshopProjects(deps: WorkshopClientDeps, sessionId: string): Promise<WorkshopProjectsResult> {
  const res = await post(deps, relayUrl(WORKSHOP_PROJECTS_PATH), { sessionId });
  // Only the route's own "session not found" 401 carries `expired`; a 401 because the
  // app's sign-in lapsed must not forget the Overleaf session (its sealed row would be orphaned).
  if (!res.ok) return { ok: false, expired: res.status === 401 && res.expired, message: res.message };
  // The Rust side drops malformed entries and returns null/undefined when `projects` is not a list.
  const projects = readyCore().workshopProjectList(res.body) as WorkshopProject[] | null | undefined;
  if (!projects) return { ok: false, expired: false, message: "The server did not return a project list." };
  // Sorting uses Intl (localeCompare), so it stays in TypeScript.
  return { ok: true, projects: [...projects].sort((a, b) => a.name.localeCompare(b.name)) };
}

/**
 * `listWorkshopProjects`, shared for `keepMs`: the editor sidebar and each Overleaf tab
 * ask for the same list as they mount. `fresh` (Retry) asks again; a failure is not kept.
 */
export function sharedProjectLister(keepMs = 60_000, now: () => number = Date.now) {
  let kept: { deps: WorkshopClientDeps; sessionId: string; at: number; result: Promise<WorkshopProjectsResult> } | null = null;
  return (deps: WorkshopClientDeps, sessionId: string, fresh = false): Promise<WorkshopProjectsResult> => {
    if (!fresh && kept && kept.deps === deps && kept.sessionId === sessionId && now() - kept.at < keepMs) return kept.result;
    const result = listWorkshopProjects(deps, sessionId);
    const entry = { deps, sessionId, at: now(), result };
    kept = entry;
    void result.then((r) => { if (!r.ok && kept === entry) kept = null; });
    return result;
  };
}

/**
 * Forgets the stored session server-side. Best effort: the caller forgets it locally regardless.
 * A sealed token has no row to delete, and sending it in a query string would put it in access logs.
 */
export async function signOutOfWorkshop(deps: WorkshopClientDeps, sessionId: string): Promise<void> {
  if (sessionId.startsWith(SEALED_SESSION_PREFIX)) return;
  try {
    await deps.fetch(`${relayUrl(WORKSHOP_SESSION_PATH)}?id=${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
      headers: await deps.authHeaders(),
    });
  } catch {
    // Nothing to tell the user: a missed delete leaves a sealed row only this user can read.
  }
}

export type Posted = { ok: true; body: unknown } | { ok: false; status: number; expired: boolean; message: string };

/**
 * POSTs JSON to one of the app's Workshop routes; every failure is a message. A failure while
 * the page is leaving never settles: the IDE would log it to the console of a page that is going away.
 */
export async function post(deps: WorkshopClientDeps, path: string, payload: unknown): Promise<Posted> {
  const abandoned = () => new Promise<never>(() => {});
  let res: Response;
  try {
    res = await deps.fetch(path, {
      method: "POST",
      headers: await deps.authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (deps.leaving?.()) return abandoned();
    return { ok: false, status: 0, expired: false, message: `Could not reach Overleaf: ${err instanceof Error ? err.message : String(err)}` };
  }
  const body = (await res.json().catch(() => null)) as { error?: unknown; expired?: unknown } | null;
  if (!res.ok) {
    if (deps.leaving?.()) return abandoned();
    const error = typeof body?.error === "string" && body.error.trim() ? body.error : null;
    return {
      ok: false,
      status: res.status,
      expired: body?.expired === true,
      message: error ?? `Overleaf request failed (HTTP ${res.status}).`,
    };
  }
  return { ok: true, body: body ?? {} };
}
