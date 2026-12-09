import type { SupabaseClient } from "@supabase/supabase-js";
import type { CollabSnapshotHelpers, CollabSession } from "@/features/collab/application/parts";
import type { NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import type { NoteBringIn } from "@/features/collab/application/bring-in";
import { LOCAL_USER_ID, type ICrdtUpdateStore, type ICurrentUserProvider } from "@weaveforge/core";

/** One type's share keys and bring-in on the relay. */
type RelayDocs = {
  keys: Pick<NoteShareKeys, "find">;
  bringIn?: (id: string) => NoteBringIn;
};

export class CollabFacade {
  constructor(
    private readonly inner: {
      crdtStore: ICrdtUpdateStore;
      crdtSnapshotStore: import("@/features/collab/infrastructure/parts").CrdtSnapshotStore;
      db: SupabaseClient;
      session: ICurrentUserProvider;
      projectId: () => string | null;
      /** Files mode with a relay: notes go live over it under their share key; papers' summaries under theirs (0.9.12). */
      relay?: RelayDocs & {
        origin: string;
        token: () => Promise<string | null>;
        papers?: RelayDocs;
      };
      /** Files mode: the only types still live over Realtime; any other type without a relay is local. */
      liveTypes?: readonly string[];
    },
  ) {}

  /**
   * One session object per resource, reused.
   *
   * The editor keys its Yjs/CodeMirror effect on this object, so a fresh one
   * per call meant a new identity on every render: the editor tore itself down
   * and rebuilt, each teardown flushed a save, each save re-rendered the host,
   * and round it went. The call site was fixed with a `useMemo`, but the
   * identity is a property of the session, not of one caller remembering to
   * memoise — so it is cached here too.
   */
  private readonly sessionCache = new Map<string, CollabSession>();

  collabSession(resourceType: string, resourceId: string): CollabSession {
    const cacheKey = `${resourceType}\u0000${resourceId}`;
    const cached = this.sessionCache.get(cacheKey);
    if (cached) return cached;

    const snapshot = this.snapshotHelpers(resourceType, resourceId);
    const session: CollabSession = {
      crdtStore: this.inner.crdtStore,
      db: this.inner.db,
      projectId: this.inner.projectId,
      crdtUpdateStore: snapshot.crdtUpdateStore,
      getSnapshotUpto: snapshot.getSnapshotUpto,
    };
    const relay = this.inner.relay;
    const docs = resourceType === "vault_page" ? relay : resourceType === "paper" ? relay?.papers : undefined;
    if (relay && docs) {
      session.relay = {
        origin: relay.origin,
        token: relay.token,
        shareKey: () => docs.keys.find(resourceId),
        bringIn: docs.bringIn?.(resourceId),
      };
    } else if (this.inner.liveTypes && !this.inner.liveTypes.includes(resourceType)) {
      session.local = true;
    }
    this.sessionCache.set(cacheKey, session);
    return session;
  }

  snapshotHelpers(resourceType: string, resourceId: string): CollabSnapshotHelpers {
    const store = this.inner.crdtSnapshotStore;
    return {
      getSnapshotUpto: () => store.getSnapshotUpto(resourceType, resourceId),
      crdtUpdateStore: this.inner.crdtStore,
    };
  }

  /** Who an edit is by: the signed-in user, or the local user when signed out (files need no account). */
  async authorId(): Promise<string> {
    return (await this.inner.session.getCurrentUserId()) ?? LOCAL_USER_ID;
  }

  requireUserId() {
    return this.inner.session.requireUserId();
  }
}
