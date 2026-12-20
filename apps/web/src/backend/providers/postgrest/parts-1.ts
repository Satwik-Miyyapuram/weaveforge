import { readBackendConfig } from "@/backend/parts";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import {
  createClient,
  type SupabaseClient,
  type SupabaseClientOptions,
} from "@supabase/supabase-js";

// --- client ---
let client: SupabaseClient | null = null;
/** What the cached singleton was built from, so a different ask is not silently ignored. */
let clientKey: string | null = null;

/**
 * Browser data client (singleton). Used only by the PostgREST backend provider.
 * `dataUrl` points REST calls at the self-hosted PostgREST (same JWT secret, so the session carries
 * over); auth, realtime and storage stay on `url`. Defaults to the configured one: the first caller wins the singleton.
 */
export function createDataClient(
  url: string,
  anonKey: string,
  dataUrl: string | undefined = readBackendConfig().dataUrl,
): SupabaseClient {
  const key = `${url}|${anonKey}|${dataUrl ?? ""}`;
  // A second ask with different parameters is a wiring bug, not a cache hit:
  // returning the existing client would send traffic to the wrong backend.
  if (client && clientKey === key) return client;
  client = createClient(url, anonKey, dataApiOptions(url, dataUrl));
  clientKey = key;
  return client;
}

/**
 * A client for one request, with the data-API rewrite applied, so API routes read the same database
 * as the browser. Not a singleton: these carry per-request credentials.
 */
export function createRestClient(
  url: string,
  key: string,
  options?: SupabaseClientOptions<"public">,
  dataUrl: string | undefined = readBackendConfig().dataUrl,
): SupabaseClient {
  const rewrite = dataApiOptions(url, dataUrl);
  return createClient(url, key, {
    ...options,
    global: { ...options?.global, ...rewrite.global },
  });
}

let realtimeClient: SupabaseClient | null = null;
let realtimeKey: string | null = null;

/**
 * The client whose websocket carries broadcast channels; it needs its own client since supabase-js
 * derives the realtime endpoint from its base URL. Broadcast RLS reads current rows, so realtime must
 * follow the data. Returns the main client when `realtimeUrl` is unset.
 */
/**
 * Encode every outgoing socket frame as Phoenix's plain-JSON tuple. The self-hosted Realtime closes
 * the socket (1011) on realtime-js's binary broadcast frames; CRDT updates are base64 anyway.
 */
export function encodeRealtimeMessageAsJson(
  msg: { join_ref?: string | null; ref?: string | null; topic: string; event: string; payload: unknown },
  callback: (result: string) => void,
): void {
  callback(JSON.stringify([msg.join_ref, msg.ref, msg.topic, msg.event, msg.payload]));
}

export function getRealtimeClient(main: SupabaseClient): SupabaseClient {
  const config = readBackendConfig();
  const url = config.realtimeUrl;
  const anonKey = config.supabaseAnonKey;
  if (!url || !anonKey || url === config.supabaseUrl) return main;

  const key = `${url}|${anonKey}`;
  if (!realtimeClient || realtimeKey !== key) {
    // A config change replaces the client: close the old socket first, or it
    // keeps reconnecting with nothing left to read it.
    closeRealtimeClient();
    realtimeClient = createClient(url, anonKey, {
      // This client exists for its socket. It must never try to own a session:
      // the tokens come from the client that did the sign-in.
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      // Pulled per join rather than pushed on sign-in: a join sent before the first session read
      // resolves would go out anonymous and be refused by a private channel's policy.
      accessToken: async () => (await main.auth.getSession()).data.session?.access_token ?? null,
      realtime: { encode: encodeRealtimeMessageAsJson },
    });
    realtimeKey = key;
    // Prime the socket's token immediately. `setAuth()` with no argument
    // resolves through the `accessToken` callback above; doing it here means
    // the first `subscribe()` — which a screen can fire on its very first
    // render — already has a token to send rather than joining anonymously.
    realtimeClient.realtime
      .setAuth()
      .catch((err: unknown) =>
        logToApp({ level: "warn", source: "realtime", message: "Realtime auth failed", detail: formatError(err) }),
      );
  }
  return realtimeClient;
}

function closeRealtimeClient(): void {
  void realtimeClient?.realtime.disconnect();
  realtimeClient = null;
  realtimeKey = null;
}

/** The `global.fetch` override: the data-API rewrite, and a failure that names its target. */
function dataApiOptions(url: string, dataUrl: string | undefined): SupabaseClientOptions<"public"> {
  const rewrite = dataUrl && dataUrl !== url ? dataApiRewriter(url, dataUrl) : (href: string) => href;
  return { global: { fetch: routedFetch(rewrite) }, ...desktopAuthOptions() };
}

/**
 * In the desktop app, finish sign-in with PKCE (a `code` in the query) rather than the implicit flow:
 * a URL fragment never reaches the shell's loopback listener. Browsers keep their flow.
 */
function desktopAuthOptions(): SupabaseClientOptions<"public"> {
  // Read off `window` rather than through `lib/desktop-bridge`, which is a
  // client module; this file is built for the server too.
  if (typeof window === "undefined" || !window.weaveforge) return {};
  return { auth: { flowType: "pkce" } };
}

/**
 * Send REST traffic to the data API and everything else to the auth project, by rewriting at the
 * fetch layer, so one client and one session serve both.
 */
function dataApiRewriter(supabaseUrl: string, dataUrl: string): (href: string) => string {
  const restPrefix = `${supabaseUrl.replace(/\/$/, "")}/rest/v1`;
  const dataBase = dataUrl.replace(/\/$/, "");
  // PostgREST serves the tables at its root, so `/rest/v1` is dropped.
  return (href) => (href.startsWith(restPrefix) ? `${dataBase}${href.slice(restPrefix.length)}` : href);
}

/**
 * One fetch for every request the client makes: it moves the ones that belong
 * to the data API, and makes a failure say where it was going.
 */
function routedFetch(rewrite: (href: string) => string): typeof fetch {
  return async (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const target = rewrite(href);
    try {
      if (target === href) return await fetch(input, init);
      // Never let a framework cache stand in front of the database: Next.js caches route-handler fetches
      // unless they opt out, which once served the MCP relay a cached empty batch forever.
      const uncached: RequestInit = { cache: "no-store" };
      if (typeof input === "string" || input instanceof URL) {
        return await fetch(target, { ...init, ...uncached });
      }
      // A Request carries its own body and headers; rebuild it around the new URL
      // rather than passing it as `init`, so the opt-out actually applies.
      return await fetch(new Request(target, input), uncached);
    } catch (error) {
      // Only on a failing path, so the probe it may run costs nothing normally.
      throw await namedNetworkFailure(error, target);
    }
  };
}

/**
 * How long the reachability probe may take. Short on purpose: an unresolvable name hangs for the
 * DNS timeout (~7 s), and a live server answers a `HEAD` well within 2.5 s.
 */
const PROBE_TIMEOUT_MS = 2500;

/**
 * Whether the host answers when the browser does not apply CORS to the request.
 * `no-cors` resolves on any response and rejects only on transport failure, so this says "the host
 * answered", never "the host accepts our origin". Probes a path the data API serves.
 */
export async function hostAnswersWithoutOrigin(target: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const url = new URL(target);
    // `/rest/v1/` rather than the root, which PostgREST answers with a 404.
    const base = url.pathname.startsWith("/rest/")
      ? `${url.protocol}//${url.host}/rest/v1/`
      : `${url.protocol}//${url.host}/`;
    const probe = fetch(base, { method: "HEAD", mode: "no-cors", cache: "no-store" });
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("probe timed out")), PROBE_TIMEOUT_MS);
    });
    await Promise.race([probe, expired]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Re-throw a network failure with the host it could not reach and, when the probe resolves, that the
 * host is up (not a CORS verdict). A bare `Failed to fetch` cannot say which of the two origins failed.
 * Anything that is not a network failure passes through untouched.
 */
export async function namedNetworkFailure(error: unknown, target: string): Promise<unknown> {
  if (!(error instanceof TypeError)) return error;
  let host = target;
  try {
    host = new URL(target).host;
  } catch {
    // Not a URL that parses — report it as given rather than losing it.
  }
  const answered = await hostAnswersWithoutOrigin(target);
  // `(host answered)` rather than a CORS verdict, and the browser's own words are
  // carried in the message rather than dropped — they were being discarded, which
  // is why every failure read identically. `format-error.ts` reads both.
  const marker = answered ? ` (host answered) (browser said: ${error.message})` : "";
  return Object.assign(new TypeError(`${error.message} (could not reach ${host})${marker}`), {
    cause: error,
  });
}

export function resetDataClientForTests(): void {
  client = null;
  clientKey = null;
  closeRealtimeClient();
}

// --- row-access ---
/**
 * The shape every PostgREST builder resolves to: rows, or an error to throw.
 */
export interface Resolved<T> {
  data: T | null;
  error: unknown;
}

export async function run(query: PromiseLike<{ error: unknown }>): Promise<void> {
  const { error } = await query;
  if (error) throw error;
}
