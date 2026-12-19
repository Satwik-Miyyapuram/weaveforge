import type { LogImageStore } from "@/features/logbook/infrastructure/parts";
import { LOG_IMAGE_PREFIX } from "@/features/logbook/lib/log-image-ref";
import { readyCore } from "@/lib/rust-core";
import type { ILogEntryManager, ILogSyncIntegration, IReaderAnnotationProjectSource, ILogEntryRepository, INotificationIntegration, LogEntry } from "@weaveforge/core";

export class LogbookFacade {
  constructor(
    private readonly deps: {
      logEntries: ILogEntryRepository;
      addLogEntry: ILogEntryManager;
      logSync: ILogSyncIntegration;
      notifications: INotificationIntegration;
      images: Pick<LogImageStore, "upload" | "fetchBlobs"> & {
        /** Moves a picture of page `from` beside page `to`; left out where pictures do not sit beside their file. */
        adopt?: (ref: string, from: string, to: string) => Promise<string>;
      };
      /** The page a new entry's pictures stage under until it is saved; "draft" when left out. */
      draftImagePage?: () => string;
      /** Reader marks project-wide, for drafting a day's reading. */
      readingMarks: IReaderAnnotationProjectSource;
    },
  ) {}

  loadEntries() {
    return this.deps.logEntries.list();
  }

  /** Every reader mark in the project, each with its paper and page. */
  listReadingMarks() {
    return this.deps.readingMarks.listForProject();
  }

  get addLogEntry() {
    return this.deps.addLogEntry;
  }

  /**
   * Replace one entry's body, keeping what it already is.
   *
   * ILogEntryManager.update takes the kind as well as the body, because the
   * logbook screen has both: it renders a Kind select beside the text. A pane
   * that edits the *markdown* has no opinion about the kind — it is metadata, in
   * the same category as a milestone's status — and a caller with no opinion
   * must not be able to clear one by omission. So the current row is read and
   * its kind passed back unchanged, here, where the logbook's own rule about
   * editability lives.
   *
   * The fallback kind is not reachable for a row that exists, and that is the
   * point: `getById` answering null means there is nothing to edit, and the
   * update throws NotFound either way. Naming a value here keeps the failure the
   * one the use case already reports rather than inventing a second one.
   *
   * `base`: the body the editor started from (see ILogEntryManager.update).
   */
  async saveEntryBody(id: string, body: string, base?: string): Promise<LogEntry> {
    const existing = await this.deps.logEntries.getById(id);
    return this.deps.addLogEntry.update(id, { body, kind: existing?.kind ?? "daily" }, base);
  }

  pushLog(entry: LogEntry) {
    return this.deps.logSync.pushLog(entry);
  }

  /** Announce a newly created entry; edits are not re-posted. */
  notifyNewLog(entry: LogEntry) {
    return this.deps.notifications.notifyLogEntry(entry);
  }

  removeLog(entry: LogEntry) {
    return this.deps.logSync.removeLog(entry);
  }

  /** Store a pasted or dropped image under the entry it belongs to (S-16). */
  uploadImage(entryId: string, blob: Blob, ext: string) {
    return this.deps.images.upload(entryId, blob, ext);
  }

  /** Store a picture pasted into a new entry, which has no file yet: it stages under the draft page. */
  uploadDraftImage(blob: Blob, ext: string) {
    return this.deps.images.upload(this.draftPage(), blob, ext);
  }

  /** Moves the staged pictures `entry` names beside its file and saves the body that names them there. */
  async adoptDraftImages(entry: LogEntry): Promise<LogEntry> {
    const images = this.deps.images;
    if (!images.adopt) return entry;
    let body = entry.body;
    for (const path of readyCore().imagePathsInBody(entry.body, LOG_IMAGE_PREFIX)) {
      const moved = await images.adopt(path, this.draftPage(), entry.id);
      if (moved !== path) body = body.replaceAll(`${LOG_IMAGE_PREFIX}${path}`, `${LOG_IMAGE_PREFIX}${moved}`);
    }
    return body === entry.body ? entry : this.saveEntryBody(entry.id, body, entry.body);
  }

  private draftPage(): string {
    return this.deps.draftImagePage?.() ?? "draft";
  }

  fetchImageBlobs(paths: readonly string[]) {
    return this.deps.images.fetchBlobs(paths);
  }
}
