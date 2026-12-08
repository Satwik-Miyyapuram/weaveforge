/**
 * 0.9.8 sharing for file-mode notes: a note is shared by putting its Yjs state on
 * the relay under the note's share key and granting the member there. With `papers`
 * (0.9.12), a paper's summary is shared the same way under the paper's own key.
 * With `experiments` (0.9.12), an experiment is shared as a read-only JSON snapshot
 * (a feed) under its own key, put again on each save. Other types, and the blanket
 * grants, stay on the org-server repository.
 */
import type { Experiment, IShareRepository, NewShareInput, Share, ShareLink, ShareableType } from "@weaveforge/core";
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

/** One type whose items are shared as a read-only snapshot (a relay feed). */
export interface RelayFeeds {
  keys: NoteShareKeys;
  /** What the recipients read: the item as it is now. */
  snapshot: (id: string) => Promise<unknown>;
}

/** A supervision feed's key; those are read on the supervision pages, never listed on /shared. */
const SUPERVISION_KEY = "sup-";
/** An experiment snapshot's key. */
export const EXPERIMENT_KEY = "exp-";
/** A paper summary's key (0.9.12); an older unprefixed one is replaced on the next share (`shareCopy`). */
export const PAPER_KEY = "pap-";

/** What a received key holds; anything without a known prefix is a note. */
function kindOfKey(key: string): ShareableType {
  if (key.startsWith(EXPERIMENT_KEY)) return "experiment";
  if (key.startsWith(PAPER_KEY)) return "paper";
  return "vault_page";
}

export class RelayShareRepository implements IShareRepository {
  constructor(
    private readonly deps: RelayDocs & {
      client: Pick<
        RelayShareClient,
        "share" | "grant" | "listGrants" | "listReceived" | "revoke" | "createLink" | "redeemLink" | "putFeed" | "readFeed"
      >;
      fallback: IShareRepository;
      papers?: RelayDocs;
      experiments?: RelayFeeds;
    },
  ) {}

  async grant(input: NewShareInput): Promise<Share> {
    if (input.resourceType === "experiment" && input.resourceId !== null && this.deps.experiments) {
      const id = input.resourceId!;
      const key = await this.deps.experiments.keys.ensure(id);
      await this.deps.client.share({ key, kind: "feed", state: new Uint8Array() });
      await this.deps.client.putFeed(key, await this.deps.experiments.snapshot(id));
      // A snapshot takes no comments and no edits: view is all it grants.
      const grant = await this.replaceGrant(key, input.recipientId, "view");
      return toShare(grant, input.resourceType, id);
    }
    const docs = this.docs(input.resourceType, input.resourceId);
    if (!docs) return this.deps.fallback.grant(input);
    const id = input.resourceId!;
    const key = await this.shareCopy(docs, id);
    const grant = await this.replaceGrant(key, input.recipientId, input.access ?? "view");
    return toShare(grant, input.resourceType, id);
  }

  /**
   * Moves a paper shared under a key from before the prefix to a prefixed one, so
   * its people see it as a paper without the owner sharing it again.
   */
  async rekeyPaper(paperId: string): Promise<void> {
    if (this.deps.papers) await this.shareCopy(this.deps.papers, paperId);
  }

  /**
   * Puts the item's copy on the relay under its key; sharing again keeps the
   * relay's copy, so this is safe on every grant. When the key was replaced (a
   * paper key from before the prefix), the people on the old key move to the new
   * one and the old key's grants and links go, so nobody lists the item twice.
   */
  private async shareCopy(docs: RelayDocs, id: string): Promise<string> {
    const old = await docs.keys.find(id);
    const key = await docs.keys.ensure(id);
    await this.deps.client.share({ key, kind: "note", state: await docs.seed(id, key) });
    if (old === null || old === key) return key;
    for (const g of await this.deps.client.listGrants(old)) {
      if (g.grantee_user !== null) await this.replaceGrant(key, g.grantee_user, g.permission);
    }
    for (const g of await this.deps.client.listGrants(old)) await this.deps.client.revoke(g.id);
    return key;
  }

  /**
   * The relay adds a grant on every call, so changing someone's access would leave
   * both rows. The new grant lands first, then that person's older ones go: they
   * never lose access in between.
   */
  private async replaceGrant(key: string, user: string, permission: Share["access"]): Promise<RelayGrant> {
    const before = await this.deps.client.listGrants(key);
    const grant = await this.deps.client.grant({ key, user, permission });
    for (const old of before) {
      if (old.grantee_user === user && old.id !== grant.id) await this.deps.client.revoke(old.id);
    }
    return grant;
  }

  async revoke(id: string): Promise<void> {
    if (!id.startsWith(RELAY)) return this.deps.fallback.revoke(id);
    const rest = id.slice(RELAY.length);
    const cut = rest.indexOf(":");
    // Only the grant goes. The relay copy and the note's key stay even after the
    // last person is removed: unsharing deletes the copy, and with it any guest
    // edits the owner has not opened yet. The owner pulls them on next open.
    for (const grant of (cut < 0 ? rest : rest.slice(0, cut)).split(",")) await this.deps.client.revoke(grant);
  }

  async listForResource(resourceType: ShareableType, resourceId: string | null): Promise<Share[]> {
    const keys = this.docs(resourceType, resourceId)?.keys ?? this.feedKeys(resourceType, resourceId);
    if (!keys) return this.deps.fallback.listForResource(resourceType, resourceId);
    const key = await keys.find(resourceId!);
    if (!key) return [];
    // A link grant names nobody; the link panel lists those. Someone shared with
    // by name who also opened a link holds two grants: they list once, at their
    // best access, and the row's id carries every grant so Remove takes all.
    const byPerson = new Map<string, RelayGrant[]>();
    for (const g of await this.deps.client.listGrants(key)) {
      if (g.grantee_user === null) continue;
      byPerson.set(g.grantee_user, [...(byPerson.get(g.grantee_user) ?? []), g]);
    }
    return [...byPerson.values()].map((held) => {
      const best = held.reduce((a, b) => (RANK[b.permission] > RANK[a.permission] ? b : a));
      return { ...toShare(best, resourceType, resourceId!), id: `${RELAY}${held.map((g) => g.id).join(",")}:${resourceId}` };
    });
  }

  /** Puts a shared experiment's snapshot again after a save. An unshared one is left alone. */
  async republishExperiment(id: string): Promise<void> {
    const feeds = this.deps.experiments;
    const key = feeds ? await feeds.keys.find(id) : null;
    if (!feeds || !key) return;
    await this.deps.client.putFeed(key, await feeds.snapshot(id));
  }

  /** An experiment snapshot shared with me; null when there is none to read (no feed, no access, no relay). */
  async readSharedExperiment(key: string): Promise<Experiment | null> {
    try {
      const { state } = await this.deps.client.readFeed(key);
      return (state ?? null) as Experiment | null;
    } catch (error) {
      if (error instanceof RelayUnreachableError) return null;
      if (error instanceof RelayHttpError && (error.status === 403 || error.status === 404)) return null;
      throw error;
    }
  }

  /** Whether links for this item live on the relay (0.9.12) rather than the org server. */
  takesLinks(type: ShareableType, id: string): boolean {
    return this.docs(type, id) !== null;
  }

  /** A view link for the item's shared copy. The token is shown once. */
  async createLink(type: ShareableType, id: string, expiresAt: string | null): Promise<{ urlToken: string }> {
    const docs = this.docs(type, id);
    if (!docs) throw new Error("This item is not shared through the relay.");
    const key = await this.shareCopy(docs, id);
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
    return { resourceType: kindOfKey(target_id), resourceId: target_id, href: relayNoteHref(target_id) };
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
   * Relay grants naming me, newest first, one per note. "unreachable" when the relay
   * could not be reached, so the page can say items are missing; null when it did not
   * answer otherwise: it does not serve the route yet (404) or there is no session.
   * Callers must not treat either as an empty list. Any other failure (401, 500) is
   * an error the caller shows.
   */
  async listReceivedRelayNotes(): Promise<Share[] | null | "unreachable"> {
    let grants: RelayGrant[];
    try {
      grants = await this.deps.client.listReceived();
    } catch (error) {
      if (error instanceof RelayUnreachableError) return "unreachable";
      if (error instanceof RelaySignedOutError) return null;
      if (error instanceof RelayHttpError && error.status === 404) return null;
      throw error;
    }
    const seen = new Set<string>();
    const shares: Share[] = [];
    for (const grant of grants) {
      // Project-scope grants name a project, not a note; only note shares list here.
      if (grant.scope === "project" || seen.has(grant.target_id)) continue;
      if (grant.target_id.startsWith(SUPERVISION_KEY)) continue;
      seen.add(grant.target_id);
      shares.push(toReceivedShare(grant));
    }
    return shares;
  }

  private feedKeys(type: ShareableType, id: string | null): NoteShareKeys | null {
    return type === "experiment" && id !== null ? (this.deps.experiments?.keys ?? null) : null;
  }

  /** The relay side for one item of `type`; null for a blanket grant or a type kept on the org server. */
  private docs(type: ShareableType, id: string | null): RelayDocs | null {
    if (id === null) return null;
    if (type === "vault_page") return this.deps;
    return type === "paper" ? (this.deps.papers ?? null) : null;
  }
}

const RANK: Record<Share["access"], number> = { view: 0, comment: 1, edit: 2 };

function toShare(grant: RelayGrant, type: ShareableType, id: string): Share {
  const recipientName = grant.grantee_name?.trim();
  return {
    id: `${RELAY}${grant.id}:${id}`,
    ownerId: "",
    recipientId: grant.grantee_user ?? "",
    resourceType: type,
    resourceId: id,
    access: grant.permission,
    createdAt: "",
    ...(recipientName ? { recipientName } : {}),
  };
}

function toReceivedShare(grant: RelayGrant): Share {
  const ownerName = grant.owner_name?.trim();
  return {
    id: `${RELAY}${grant.id}`,
    ownerId: grant.owner ?? "",
    recipientId: grant.grantee_user ?? "",
    resourceType: kindOfKey(grant.target_id),
    // The item id on a relay grant is the note's share key, not its path.
    resourceId: grant.target_id,
    access: grant.permission,
    createdAt: "",
    ...(ownerName ? { ownerName } : {}),
  };
}
