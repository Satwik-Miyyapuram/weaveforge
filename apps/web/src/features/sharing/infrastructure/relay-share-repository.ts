/**
 * 0.9.8 sharing for file-mode notes: a note is shared by putting its Yjs state on
 * the relay under the note's share key and granting the member there. With `papers`
 * (0.9.12), a paper's summary is shared the same way under the paper's own key.
 * Other types, and the blanket grants, stay on the org-server repository.
 */
import type { IShareRepository, NewShareInput, Share, ShareLink, ShareableType } from "@weaveforge/core";
import { RELAY_SHARE_PREFIX as RELAY, relayNoteHref } from "../domain/relay-share";
import {
  RelayHttpError,
  RelaySignedOutError,
  RelayUnreachableError,
  type RelayGrant,
  type RelayShareClient,
} from "./relay-share-client";

/** A note's share key, kept in the note itself so it survives a rename. */
export interface NoteShareKeys {
  find(noteId: string): Promise<string | null>;
  /** The key, written into the note first when it has none. */
  ensure(noteId: string): Promise<string>;
  /** Drops the key once the note is no longer shared. */
  clear(noteId: string): Promise<void>;
}

/** One type whose items are shared as a text copy on the relay. */
export interface RelayDocs {
  keys: NoteShareKeys;
  /** The item's current text as a Yjs update, for the shared copy under `key`. */
  seed: (id: string, key: string) => Promise<Uint8Array>;
}

export class RelayShareRepository implements IShareRepository {
  constructor(
    private readonly deps: RelayDocs & {
      client: Pick<RelayShareClient, "share" | "grant" | "listGrants" | "listReceived" | "revoke" | "createLink" | "redeemLink">;
      fallback: IShareRepository;
      papers?: RelayDocs;
    },
  ) {}

  async grant(input: NewShareInput): Promise<Share> {
    const docs = this.docs(input.resourceType, input.resourceId);
    if (!docs) return this.deps.fallback.grant(input);
    const id = input.resourceId!;
    const key = await docs.keys.ensure(id);
    // Sharing again keeps the relay's copy, so this is safe on every grant.
    await this.deps.client.share({ key, kind: "note", state: await docs.seed(id, key) });
    const grant = await this.deps.client.grant({ key, user: input.recipientId, permission: input.access ?? "view" });
    return toShare(grant, input.resourceType, id);
  }

  async revoke(id: string): Promise<void> {
    if (!id.startsWith(RELAY)) return this.deps.fallback.revoke(id);
    const rest = id.slice(RELAY.length);
    const cut = rest.indexOf(":");
    // Only the grant goes. The relay copy and the note's key stay even after the
    // last person is removed: unsharing deletes the copy, and with it any guest
    // edits the owner has not opened yet. The owner pulls them on next open.
    await this.deps.client.revoke(cut < 0 ? rest : rest.slice(0, cut));
  }

  async listForResource(resourceType: ShareableType, resourceId: string | null): Promise<Share[]> {
    const docs = this.docs(resourceType, resourceId);
    if (!docs) return this.deps.fallback.listForResource(resourceType, resourceId);
    const key = await docs.keys.find(resourceId!);
    if (!key) return [];
    // A link grant names nobody; the link panel lists those.
    return (await this.deps.client.listGrants(key))
      .filter((g) => g.grantee_user !== null)
      .map((g) => toShare(g, resourceType, resourceId!));
  }

  /** Whether links for this item live on the relay (0.9.12) rather than the org server. */
  takesLinks(type: ShareableType, id: string): boolean {
    return this.docs(type, id) !== null;
  }

  /** A view link for the item's shared copy. The token is shown once. */
  async createLink(type: ShareableType, id: string, expiresAt: string | null): Promise<{ urlToken: string }> {
    const docs = this.docs(type, id);
    if (!docs) throw new Error("This item is not shared through the relay.");
    const key = await docs.keys.ensure(id);
    await this.deps.client.share({ key, kind: "note", state: await docs.seed(id, key) });
    const { token } = await this.deps.client.createLink({ key, permission: "view", expiresAt });
    return { urlToken: token };
  }

  async listLinks(type: ShareableType, id: string): Promise<ShareLink[]> {
    const docs = this.docs(type, id);
    if (!docs) return [];
    const key = await docs.keys.find(id);
    if (!key) return [];
    return (await this.deps.client.listGrants(key))
      .filter((g) => g.grantee_user === null)
      .map((g) => ({
        id: `${RELAY}${g.id}:${id}`,
        ownerId: "",
        resourceType: type,
        resourceId: id,
        access: "view" as const,
        expiresAt: g.expires_at,
        createdAt: "",
      }));
  }

  /** Opens a link: the caller gets their own view grant, and the address of the shared copy. */
  async redeemLink(token: string): Promise<{ resourceType: ShareableType; resourceId: string; href: string }> {
    const { target_id } = await this.deps.client.redeemLink(token);
    return { resourceType: "vault_page", resourceId: target_id, href: relayNoteHref(target_id) };
  }

  /**
   * Org shares only. Relay share keys never appear here, so org consumers
   * (duplicate-shared-vault, shareCoversResource) keep their org-only contract.
   * The `/shared` page reads relay notes through `listReceivedRelayNotes`.
   */
  listSharedWithMe(resourceType?: ShareableType): Promise<Share[]> {
    return this.deps.fallback.listSharedWithMe(resourceType);
  }

  /**
   * Relay grants naming me, newest first, one per note. Null when the relay did not
   * answer: it does not serve the route yet (404), cannot be reached, or there is no
   * session. Callers must not treat null as an empty list. Any other failure (401,
   * 500) is an error the caller shows.
   */
  async listReceivedRelayNotes(): Promise<Share[] | null> {
    let grants: RelayGrant[];
    try {
      grants = await this.deps.client.listReceived();
    } catch (error) {
      if (error instanceof RelayUnreachableError || error instanceof RelaySignedOutError) return null;
      if (error instanceof RelayHttpError && error.status === 404) return null;
      throw error;
    }
    const seen = new Set<string>();
    const shares: Share[] = [];
    for (const grant of grants) {
      // Project-scope grants name a project, not a note; only note shares list here.
      if (grant.scope === "project" || seen.has(grant.target_id)) continue;
      seen.add(grant.target_id);
      shares.push(toReceivedShare(grant));
    }
    return shares;
  }

  /** The relay side for one item of `type`; null for a blanket grant or a type kept on the org server. */
  private docs(type: ShareableType, id: string | null): RelayDocs | null {
    if (id === null) return null;
    if (type === "vault_page") return this.deps;
    return type === "paper" ? (this.deps.papers ?? null) : null;
  }
}

function toShare(grant: RelayGrant, type: ShareableType, id: string): Share {
  return {
    id: `${RELAY}${grant.id}:${id}`,
    ownerId: "",
    recipientId: grant.grantee_user ?? "",
    resourceType: type,
    resourceId: id,
    access: grant.permission,
    createdAt: "",
  };
}

function toReceivedShare(grant: RelayGrant): Share {
  return {
    id: `${RELAY}${grant.id}`,
    ownerId: grant.owner ?? "",
    recipientId: grant.grantee_user ?? "",
    resourceType: "vault_page",
    // The item id on a relay grant is the note's share key, not its path.
    resourceId: grant.target_id,
    access: grant.permission,
    createdAt: "",
  };
}
