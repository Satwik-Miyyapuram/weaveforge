/**
 * 0.9.8 sharing for file-mode notes: a note is shared by putting its Yjs state on
 * the relay under the note's share key and granting the member there. Other types,
 * and the blanket "every note" grant, stay on the org-server repository.
 */
import type { IShareRepository, NewShareInput, Share, ShareableType } from "@weaveforge/core";
import type { RelayGrant, RelayShareClient } from "./relay-share-client";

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
 * holds the share, and the note it belongs to.
 */
const RELAY = "relay:";

export class RelayShareRepository implements IShareRepository {
  constructor(
    private readonly deps: {
      client: Pick<RelayShareClient, "share" | "grant" | "listGrants" | "revoke">;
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
    // Only the grant goes. The relay copy and the note's key stay even after the
    // last person is removed: unsharing deletes the copy, and with it any guest
    // edits the owner has not opened yet. The owner pulls them on next open.
    await this.deps.client.revoke(cut < 0 ? rest : rest.slice(0, cut));
  }

  async listForResource(resourceType: ShareableType, resourceId: string | null): Promise<Share[]> {
    if (!isNote(resourceType, resourceId)) return this.deps.fallback.listForResource(resourceType, resourceId);
    const key = await this.deps.keys.find(resourceId!);
    if (!key) return [];
    return (await this.deps.client.listGrants(key)).map((g) => toShare(g, resourceId!));
  }

  /** Notes shared with me need a relay route that does not exist yet (S4); org shares still list. */
  listSharedWithMe(resourceType?: ShareableType): Promise<Share[]> {
    return this.deps.fallback.listSharedWithMe(resourceType);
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
