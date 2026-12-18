import { getContainer } from "@/bootstrap";
import { editorImageUpload } from "@/lib/editor-image-upload";
import type { ImagePasteConfig } from "@/components/markdown/markdown-image-paste";
import { readyCore } from "@/lib/rust-core";
import { LOG_IMAGE_PREFIX } from "../lib/log-image-ref";

/**
 * How a log editor stores a dropped or pasted image: beside entry `entryId`, or staged as a draft's when
 * there is no entry yet (null), as `logimg:` (S-16).
 */
export function logImageUpload(entryId: string | null, onError: (message: string) => void): ImagePasteConfig {
  return editorImageUpload({
    store: (blob, ext) =>
      entryId === null ? getContainer().logbook.uploadDraftImage(blob, ext) : getContainer().logbook.uploadImage(entryId, blob, ext),
    toMarkdown: (path, alt) => readyCore().markdownImage(`${LOG_IMAGE_PREFIX}${path}`, alt),
    onError,
  });
}
