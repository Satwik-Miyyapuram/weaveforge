/**
 * The relay's sharing routes (0.9.8): share a document's Yjs state, stop sharing,
 * and the grants that say who may view, comment on or edit it. Server:
 * `apps/relay/server/src/collab/routes.rs`.
 *
 * Shared items are keyed by a share key, not by the note's path: the relay only
 * takes `[A-Za-z0-9_-]` ids, and a rename must not break the share.
 */
export type SharePermission = "view" | "comment" | "edit";
export type ShareKind = "note" | "canvas" | "annotations" | "feed";

export interface RelayGrant {
  id: string;
  /** The sharer. Present on grants the caller received; the relay sends it on every grant row. */
  owner?: string;
  /** The sharer's full name, when on file; the caller may not be able to read their profile. */
  owner_name?: string | null;
  /** The grantee's full name, when on file; sent on the owner's own grant list. */
  grantee_name?: string | null;
  /** `item` or `project`; only item grants name a note. */
  scope?: string;
  target_id: string;
  /** Null for a share link: anyone signed in who opens it gets their own grant. */
  grantee_user: string | null;
  permission: SharePermission;
  expires_at: string | null;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The relay answered with a non-2xx status. `status` lets callers tell 404 (route missing) from 401/500. */
export class RelayHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RelayHttpError";
  }
}

/** No session token: the caller is signed out, so there is nothing to read from the relay. */
export class RelaySignedOutError extends Error {
  constructor() {
    super("Sign in to share.");
    this.name = "RelaySignedOutError";
  }
}

/** The relay could not be reached at all (network failure, DNS, CORS-blocked preflight). */
export class RelayUnreachableError extends Error {
  constructor(cause: unknown) {
    super("Relay unreachable.", { cause });
    this.name = "RelayUnreachableError";
  }
}

const SHARE_KEY = /^[A-Za-z0-9_-]{1,128}$/;

/** A new share key: a random UUID, which only uses the characters the relay accepts. */
export function newShareKey(random: () => string = () => crypto.randomUUID()): string {
  return random();
}

export function isShareKey(value: unknown): value is string {
  return typeof value === "string" && SHARE_KEY.test(value);
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export class RelayShareClient {
  constructor(
    private readonly deps: { relayOrigin: string; token: () => Promise<string | null>; fetch?: Fetch },
  ) {}

  /** Puts the document on the relay. Sharing again is harmless; another owner's key is a 409. */
  async share(input: { key: string; kind: ShareKind; state: Uint8Array; projectId?: string | null }): Promise<void> {
    await this.call("POST", `/shared-docs/${this.key(input.key)}`, {
      kind: input.kind,
      format_version: 1,
      state: base64(input.state),
      project_id: input.projectId ?? null,
    });
  }

  /** `closing` when a device still holds the write-back lease and will write the last copy first. */
  async unshare(key: string): Promise<"closing" | "deleted"> {
    const body = (await this.call("DELETE", `/shared-docs/${this.key(key)}`)) as { status?: string };
    return body.status === "closing" ? "closing" : "deleted";
  }

  async grant(input: { key: string; user: string; permission: SharePermission; expiresAt?: string | null }): Promise<RelayGrant> {
    return (await this.call("POST", "/grants", {
      scope: "item",
      target_id: this.key(input.key),
      grantee_user: input.user,
      permission: input.permission,
      expires_at: input.expiresAt ?? null,
    })) as RelayGrant;
  }

  /** A share link for the document (0.9.12). The token comes back once; the relay keeps only its hash. */
  async createLink(input: { key: string; permission: SharePermission; expiresAt?: string | null }): Promise<{ grant: RelayGrant; token: string }> {
    return (await this.call("POST", "/grants/link", {
      scope: "item",
      target_id: this.key(input.key),
      permission: input.permission,
      expires_at: input.expiresAt ?? null,
    })) as { grant: RelayGrant; token: string };
  }

  /** Turns a link into the caller's own grant. `grant` is null when the caller owns the document. */
  async redeemLink(token: string): Promise<{ grant: RelayGrant | null; scope: string; target_id: string; permission: SharePermission }> {
    return (await this.call("POST", "/links/redeem", { token })) as {
      grant: RelayGrant | null;
      scope: string;
      target_id: string;
      permission: SharePermission;
    };
  }

  /** Replaces a feed's JSON state (owner only). */
  async putFeed(key: string, value: unknown): Promise<void> {
    await this.call("POST", `/shared-docs/${this.key(key)}/state`, { kind: "feed", encoding: "json", state: value });
  }

  /** A feed's JSON state, for its owner and grantees. */
  async readFeed(key: string): Promise<{ state: unknown; epoch: number }> {
    return (await this.call("GET", `/shared-docs/${this.key(key)}/state`)) as { state: unknown; epoch: number };
  }

  async listGrants(key?: string): Promise<RelayGrant[]> {
    const query = key ? `?target_id=${encodeURIComponent(this.key(key))}` : "";
    const body = (await this.call("GET", `/grants${query}`)) as { grants?: RelayGrant[] };
    return body.grants ?? [];
  }

  /** Live grants that name the caller as the recipient (`GET /grants/received`). */
  async listReceived(): Promise<RelayGrant[]> {
    const body = (await this.call("GET", "/grants/received")) as { grants?: RelayGrant[] };
    return body.grants ?? [];
  }

  async revoke(grantId: string): Promise<void> {
    await this.call("DELETE", `/grants/${encodeURIComponent(grantId)}`);
  }

  private key(key: string): string {
    if (!isShareKey(key)) throw new Error("Not a share key.");
    return key;
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const token = await this.deps.token();
    if (!token) throw new RelaySignedOutError();
    const doFetch = this.deps.fetch ?? ((url, init) => fetch(url, init));
    let response: Response;
    try {
      response = await doFetch(`${this.deps.relayOrigin.replace(/\/$/, "")}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw new RelayUnreachableError(error);
    }
    const text = await response.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const message = (parsed as { error?: string }).error ?? `Sharing failed (${response.status}).`;
      throw new RelayHttpError(response.status, message);
    }
    return parsed;
  }
}
