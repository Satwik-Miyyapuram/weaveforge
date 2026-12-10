import type {
  CreateShareLinkUseCase,
  DuplicateSharedPaperUseCase,
  ICurrentUserProvider,
  ILibraryPinRepository,
  IMemberRepository,
  LibraryPin,
  ManageCommentsUseCase,
  ManageShareLinksUseCase,
  ManageSharingUseCase,
  NewLibraryPinInput,
  PinSharedResourceUseCase,
  RedeemShareLinkUseCase,
  RevokeShareLinkUseCase,
  ShareableType,
} from "@weaveforge/core";
import type { ISharedReader } from "@/features/sharing/domain/shared-reader";
import type { RelayShareRepository } from "@/features/sharing/infrastructure/relay-share-repository";
import { RELAY_SHARE_PREFIX } from "@/features/sharing/domain/relay-share";
import { readyCore } from "@/lib/rust-core";
import type { LoadSharedWithMeScreenUseCase, LoadSharedWithMeScreenData } from "@/features/sharing/application/parts";

/** View links kept on the relay for items shared there (0.9.12). */
export type RelayLinks = Pick<RelayShareRepository, "takesLinks" | "createLink" | "listLinks" | "redeemLink" | "revoke">;

/** Relay link tokens start with this; org-server tokens never do. */
const RELAY_LINK_TOKEN = "wl_";

/** A share-link use case, or the one error every caller gets without it. */
function requireLinks<T>(useCase: T | null): T {
  if (!useCase) throw new Error("Share links require the PostgREST backend.");
  return useCase;
}

/** The relay, when it keeps this item's links; null sends the item to the org server. */
function relayLinksFor(relay: RelayLinks | null | undefined, resourceType?: ShareableType, resourceId?: string): RelayLinks | null {
  if (!relay || !resourceType || !resourceId) return null;
  return relay.takesLinks(resourceType, resourceId) ? relay : null;
}

export class SharingFacade {
  constructor(
    private readonly deps: {
      sharing: ManageSharingUseCase;
      comments: ManageCommentsUseCase;
      createShareLink: Pick<CreateShareLinkUseCase, "execute"> | null;
      redeemShareLink: RedeemShareLinkUseCase | null;
      manageShareLinks: Pick<ManageShareLinksUseCase, "listForResource"> | null;
      revokeShareLink: RevokeShareLinkUseCase | null;
      /** Present when the build names a relay: links for the items shared there. */
      relayLinks?: RelayLinks | null;
      session: ICurrentUserProvider;
      sharedReader: ISharedReader;
      members: IMemberRepository;
      pinShared: PinSharedResourceUseCase;
      duplicateSharedPaper: DuplicateSharedPaperUseCase;
      libraryPins: ILibraryPinRepository;
      loadSharedWithMe: Pick<LoadSharedWithMeScreenUseCase, "execute">;
    },
  ) {}

  /** Whether this item (or, with no item, any item) can get a view link. */
  shareLinksEnabled(resourceType?: ShareableType, resourceId?: string) {
    if (relayLinksFor(this.deps.relayLinks, resourceType, resourceId)) return true;
    return this.deps.createShareLink != null;
  }

  async createShareLink(input: {
    resourceType: ShareableType;
    resourceId: string;
    expiresAt?: string | null;
  }) {
    const relay = relayLinksFor(this.deps.relayLinks, input.resourceType, input.resourceId);
    if (relay) {
      const expiresAt = input.expiresAt !== undefined ? input.expiresAt : readyCore().defaultShareLinkExpiresAt(Date.now());
      return relay.createLink(input.resourceType, input.resourceId, expiresAt);
    }
    const createShareLink = requireLinks(this.deps.createShareLink);
    const ownerId = await this.deps.session.requireUserId();
    return createShareLink.execute({ ownerId, ...input });
  }

  /** Where the link leads. `href`, when set, is the address to open instead of the type's own route. */
  async redeemShareLink(urlToken: string): Promise<{ resourceType: ShareableType; resourceId: string; href?: string }> {
    if (urlToken.startsWith(RELAY_LINK_TOKEN) && this.deps.relayLinks) return this.deps.relayLinks.redeemLink(urlToken);
    return requireLinks(this.deps.redeemShareLink).execute(urlToken);
  }

  async listShareLinks(resourceType: ShareableType, resourceId: string) {
    const relay = relayLinksFor(this.deps.relayLinks, resourceType, resourceId);
    if (relay) return relay.listLinks(resourceType, resourceId);
    if (!this.deps.manageShareLinks) return [];
    return this.deps.manageShareLinks.listForResource(resourceType, resourceId);
  }

  async revokeShareLink(input: { id: string }) {
    if (input.id.startsWith(RELAY_SHARE_PREFIX) && this.deps.relayLinks) return this.deps.relayLinks.revoke(input.id);
    const revokeShareLink = requireLinks(this.deps.revokeShareLink);
    const ownerId = await this.deps.session.requireUserId();
    return revokeShareLink.execute({ ownerId, linkId: input.id });
  }

  get manageSharing() {
    return this.deps.sharing;
  }
  get manageComments() {
    return this.deps.comments;
  }
  get sharedReader() {
    return this.deps.sharedReader;
  }

  listDirectory() {
    return this.deps.members.listDirectory();
  }

  listSharedWithMe() {
    return this.deps.sharing.listSharedWithMe();
  }

  loadSharedWithMeScreen(): Promise<LoadSharedWithMeScreenData> {
    return this.deps.loadSharedWithMe.execute();
  }

  pinShared(input: NewLibraryPinInput): Promise<LibraryPin> {
    return this.deps.pinShared.execute(input);
  }

  duplicateSharedPaper(input: { resourceId: string; ownerId: string }) {
    return this.deps.duplicateSharedPaper.execute(input);
  }

  unpinShared(resourceType: ShareableType, resourceId: string) {
    return this.deps.libraryPins.unpin(resourceType, resourceId);
  }

  isPinned(resourceType: ShareableType, resourceId: string) {
    return this.deps.libraryPins.isPinned(resourceType, resourceId);
  }
}
