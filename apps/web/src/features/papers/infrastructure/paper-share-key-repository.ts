import type { IShareRepository, NewShareInput, Share, ShareableType } from "@weaveforge/core";

/** The part of the paper repository a share needs to key itself. */
export interface PaperShareKeys {
  /** The key to file a grant under; stamps an id-less paper first. */
  shareKey(ref: string): Promise<string>;
  /** The key a listing reads under; never stamps. */
  shareKeyOf(ref: string): Promise<string>;
}

/**
 * Files paper shares under the paper's id. An id-less paper's `resourceId` is its path, which
 * a rename or move would orphan, so its first grant stamps a uuid into the paper and shares
 * by that. Every other resource type passes through unchanged.
 */
export class PaperShareKeyRepository implements IShareRepository {
  constructor(
    private readonly inner: IShareRepository,
    private readonly keys: PaperShareKeys,
  ) {}

  async grant(input: NewShareInput): Promise<Share> {
    if (input.resourceType !== "paper" || !input.resourceId) return this.inner.grant(input);
    return this.inner.grant({ ...input, resourceId: await this.keys.shareKey(input.resourceId) });
  }

  revoke(id: string): Promise<void> {
    return this.inner.revoke(id);
  }

  async listForResource(resourceType: ShareableType, resourceId: string | null): Promise<Share[]> {
    if (resourceType !== "paper" || !resourceId) return this.inner.listForResource(resourceType, resourceId);
    return this.inner.listForResource(resourceType, await this.keys.shareKeyOf(resourceId));
  }

  listSharedWithMe(resourceType?: ShareableType): Promise<Share[]> {
    return this.inner.listSharedWithMe(resourceType);
  }
}

/** The paper repository as share keys, when it is the desktop file repository; null on the PostgREST build. */
export function asPaperShareKeys(repository: unknown): PaperShareKeys | null {
  const keys = repository as Partial<PaperShareKeys> | null;
  return keys && typeof keys.shareKey === "function" && typeof keys.shareKeyOf === "function" ? (keys as PaperShareKeys) : null;
}
