/**
 * 0.9.8 sharing for file-mode notes: a note is shared by putting its Yjs state on
 * the relay under the note's share key and granting the member there. Other types,
 * and the blanket "every note" grant, stay on the org-server repository.
 */
import type { IShareRepository, NewShareInput, Share, ShareableType } from "@weaveforge/core";
import { RELAY_SHARE_PREFIX as RELAY } from "../domain/relay-share";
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

/**
 * Relay share ids are `relay:<grant>:<note>`: the prefix tells revoke which store
 * holds the share, and the note lets it stop the share when its last grant goes.
 */
const RELAY = "relay:";

export class RelayShareRepository implements IShareRepository {
  constructor(
    private readonly deps: {
      client: Pick<RelayShareClient, "share" | "unshare" | "grant" | "listGrants" | "listReceived" | "revoke">;
      keys: NoteShareKeys;
      /** The note's current body as a Yjs update. */
      seed: (noteId: string) => Promise<Uint8Array>;
      fallback: IShareRepository;
    },
  ) {}

  async grant(input: NewShareInput): Promise<Share> {
    if (!isNote(input.resourceType, input.resourceId)) return this.deps.fallback.grant(input);
    const noteId = input.resourceId!;
    const key = await this.deps.keys.ensure(noteId);
    // Sharing again keeps the relay's copy, so this is safe on every grant.
    await this.deps.client.share({ key, kind: "note", state: await this.deps.seed(noteId) });
    const grant = await this.deps.client.grant({ key, user: input.recipientId, permission: input.access ?? "view" });
    return toShare(grant, noteId);
  }

  async revoke(id: string): Promise<void> {
    if (!id.startsWith(RELAY)) return this.deps.fallback.revoke(id);
    const rest = id.slice(RELAY.length);
    const cut = rest.indexOf(":");
    await this.deps.client.revoke(cut < 0 ? rest : rest.slice(0, cut));
    if (cut < 0) return;
    // The last person removed: the relay copy goes and the note keeps to its folder again.
    const noteId = rest.slice(cut + 1);
    const key = await this.deps.keys.find(noteId);
    if (!key || (await this.deps.client.listGrants(key)).length > 0) return;
    await this.deps.client.unshare(key);
    await this.deps.keys.clear(noteId);
  }

  async listForResource(resourceType: ShareableType, resourceId: string | null): Promise<Share[]> {
    if (!isNote(resourceType, resourceId)) return this.deps.fallback.listForResource(resourceType, resourceId);
    const key = await this.deps.keys.find(resourceId!);
    if (!key) return [];
    return (await this.deps.client.listGrants(key)).map((g) => toShare(g, resourceId!));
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
}

function isNote(type: ShareableType, id: string | null): boolean {
  return type === "vault_page" && id !== null;
}

function toShare(grant: RelayGrant, noteId: string): Share {
  return {
    id: `${RELAY}${grant.id}:${noteId}`,
    ownerId: "",
    recipientId: grant.grantee_user,
    resourceType: "vault_page",
    resourceId: noteId,
    access: grant.permission,
    createdAt: "",
  };
}

function toReceivedShare(grant: RelayGrant): Share {
  return {
    id: `${RELAY}${grant.id}`,
    ownerId: grant.owner ?? "",
    recipientId: grant.grantee_user,
    resourceType: "vault_page",
    // The item id on a relay grant is the note's share key, not its path.
    resourceId: grant.target_id,
    access: grant.permission,
    createdAt: "",
  };
}
