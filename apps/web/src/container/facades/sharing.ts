import type {
  CreateShareLinkUseCase,
  DuplicateSharedPaperUseCase,
  ICurrentUserProvider,
  IExperimentRepository,
  ILibraryPinRepository,
  IMemberRepository,
  IPaperRepository,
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
import type { PaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";
import type { LoadSharedWithMeScreenUseCase, LoadSharedWithMeScreenData } from "@/features/sharing/application/parts";

/** A share-link use case, or the one error every caller gets without it. */
function requireLinks<T>(useCase: T | null): T {
  if (!useCase) throw new Error("Share links require the PostgREST backend.");
  return useCase;
}

export class SharingFacade {
  constructor(
    private readonly deps: {
      sharing: ManageSharingUseCase;
      comments: ManageCommentsUseCase;
      createShareLink: CreateShareLinkUseCase | null;
      redeemShareLink: RedeemShareLinkUseCase | null;
      manageShareLinks: ManageShareLinksUseCase | null;
      revokeShareLink: RevokeShareLinkUseCase | null;
      session: ICurrentUserProvider;
      sharedReader: ISharedReader;
      members: IMemberRepository;
      pinShared: PinSharedResourceUseCase;
      duplicateSharedPaper: DuplicateSharedPaperUseCase;
      libraryPins: ILibraryPinRepository;
      papers: IPaperRepository;
      experiments: IExperimentRepository;
      loadSharedWithMe: LoadSharedWithMeScreenUseCase;
      /** Desktop only: an id-less paper is keyed by its stamped uuid, as its grants are. */
      paperKeys?: PaperShareKeys | null;
    },
  ) {}

  shareLinksEnabled() {
    return this.deps.createShareLink != null;
  }

  async createShareLink(input: {
    resourceType: ShareableType;
    resourceId: string;
    expiresAt?: string | null;
  }) {
    const createShareLink = requireLinks(this.deps.createShareLink);
    const ownerId = await this.deps.session.requireUserId();
    const resourceId = await this.keyOf(input.resourceType, input.resourceId, "shareKey");
    return createShareLink.execute({ ownerId, ...input, resourceId });
  }

  async redeemShareLink(urlToken: string) {
    return requireLinks(this.deps.redeemShareLink).execute(urlToken);
  }

  async listShareLinks(resourceType: ShareableType, resourceId: string) {
    if (!this.deps.manageShareLinks) return [];
    const key = await this.keyOf(resourceType, resourceId, "shareKeyOf");
    return this.deps.manageShareLinks.listForResource(resourceType, key);
  }

  /** A paper's key (stamping it first when `how` is "shareKey"); other resources pass through. */
  private async keyOf(resourceType: ShareableType, resourceId: string, how: keyof PaperShareKeys): Promise<string> {
    if (resourceType !== "paper" || !resourceId || !this.deps.paperKeys) return resourceId;
    return this.deps.paperKeys[how](resourceId);
  }

  async revokeShareLink(input: { id: string }) {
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
