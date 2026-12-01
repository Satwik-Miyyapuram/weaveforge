import type { CreateShareLinkUseCase, ManageShareLinksUseCase, ShareableType } from "@weaveforge/core";
import type { PaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";

/**
 * Share links on an id-less paper are filed under its stamped uuid, as its grants are.
 * Desktop only: with no paper keys (the PostgREST build) the use case is returned as is.
 */
export function keyedCreateShareLink(
  inner: Pick<CreateShareLinkUseCase, "execute">,
  keys: PaperShareKeys | null,
): Pick<CreateShareLinkUseCase, "execute"> {
  if (!keys) return inner;
  return {
    execute: async (input) =>
      inner.execute({
        ...input,
        resourceId:
          input.resourceType === "paper" && input.resourceId
            ? await keys.shareKey(input.resourceId)
            : input.resourceId,
      }),
  };
}

/** Listing reads under the paper's key without stamping it. */
export function keyedManageShareLinks(
  inner: Pick<ManageShareLinksUseCase, "listForResource">,
  keys: PaperShareKeys | null,
): Pick<ManageShareLinksUseCase, "listForResource"> {
  if (!keys) return inner;
  return {
    listForResource: async (resourceType: ShareableType, resourceId: string) =>
      inner.listForResource(
        resourceType,
        resourceType === "paper" && resourceId ? await keys.shareKeyOf(resourceId) : resourceId,
      ),
  };
}
