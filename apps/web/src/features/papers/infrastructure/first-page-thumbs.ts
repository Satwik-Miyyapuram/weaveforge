import { openAppDb, THUMB_STORE } from "@/lib/cache/parts-1";

/**
 * First-page previews of saved PDFs, kept on the device once drawn.
 *
 * Drawing one reads the whole PDF into memory and parses it; a paper page
 * opened again shows the kept image instead. Keyed by project too, since a
 * paper id is only unique inside its project folder.
 */

function thumbKey(projectRoot: string, paperId: string): string {
  return `${projectRoot}|${paperId}`;
}

export async function loadFirstPageThumb(projectRoot: string, paperId: string): Promise<Blob | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openAppDb();
    const stored = await new Promise<unknown>((resolve, reject) => {
      const req = db.transaction(THUMB_STORE, "readonly").objectStore(THUMB_STORE).get(thumbKey(projectRoot, paperId));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return stored instanceof Blob ? stored : null;
  } catch {
    return null;
  }
}

export async function saveFirstPageThumb(projectRoot: string, paperId: string, png: Blob): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openAppDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(THUMB_STORE, "readwrite");
      tx.objectStore(THUMB_STORE).put(png, thumbKey(projectRoot, paperId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* best-effort: a missing preview is drawn again next time */
  }
}

/** Cleared on sign-out: a first page is the paper's own content. */
export async function clearFirstPageThumbs(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openAppDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(THUMB_STORE, "readwrite");
      tx.objectStore(THUMB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}
