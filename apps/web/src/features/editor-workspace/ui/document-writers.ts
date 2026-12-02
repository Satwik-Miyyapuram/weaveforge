import type { getContainer } from "@/bootstrap";
import { formatError } from "@/lib/format-error";
import type { Document, EditorBases, NoteSaves } from "../application/parts";

export interface DocumentWriterDeps {
  container: ReturnType<typeof getContainer>;
  noteSaves: NoteSaves;
  editorBases: EditorBases;
  /** The document being saved, as last loaded. */
  doc: Document | undefined;
  meta?: { sessionDigests?: readonly string[]; baseBody?: string };
  /** The `EditorBases` slot of the editor that saves (sections, log entries, papers). */
  slot?: string;
  /** The tab key of the document. */
  key: string;
  setError: (message: string) => void;
  reload: () => Promise<unknown>;
  /** Called after a refused save's reload, so the editor remounts on the text on disk. */
  reseed: () => void;
}

/**
 * Which use case writes a body, as a lookup rather than an
 * `if (kind === …)` chain. It cannot live in `ui/kind.ts` — the values
 * are container calls, and that table is pure data — but it is the same
 * kind of per-kind column, and it is the one an ink note adds a row to.
 */
export function documentWriters({
  container,
  noteSaves,
  editorBases,
  doc,
  meta,
  slot,
  key,
  setError,
  reload,
  reseed,
}: DocumentWriterDeps): Record<string, (id: string, next: string) => Promise<unknown>> {
  // A note's save names the body its edit was built on (the canvas says
  // which; else the last stored body, else the loaded one), so an edit
  // someone else saved since is merged in or kept as a copy, never
  // overwritten. It resolves the stored body, which differs when merged.
  const saveNote = (id: string, next: string) =>
    noteSaves.run(id, doc?.body, async (chained) => {
      const base = meta?.baseBody ?? chained;
      const saved = await container.vault.manageVaultPage.update(id, {
        body: next,
        ...(base !== undefined ? { baseBody: base } : {}),
        ...(meta?.sessionDigests ? { sessionDigests: meta.sessionDigests } : {}),
      });
      if (saved.conflictCopyId) {
        setError(
          "Someone else changed this note at the same time. Your text was saved; theirs is kept as a conflict copy beside it.",
        );
        void reload();
      }
      return saved.body;
    });
  // The base stays after a refusal, so this editor's later saves are refused too; the reload
  // then starts a new slot, which remounts the editor on the text on disk.
  const saveEntity = (_id: string, write: (base: string | undefined) => Promise<string>) =>
    editorBases.saves
      .run(slot ?? editorBases.slot(key, doc?.body ?? ""), doc?.body, (base) =>
        write(base).catch((err: unknown) => {
          if (err instanceof Error && err.name === "ConflictError") {
            void reload()
              .catch((reloadErr: unknown) => setError(formatError(reloadErr)))
              .finally(() => {
                editorBases.reseed(key);
                reseed();
              });
          }
          throw err;
        }),
      )
      .then(() => undefined);
  return {
    vault_page: saveNote,
    // An ink note is a vault page whose body starts with the ink header (§4.1).
    ink_page: saveNote,
    paper: (id, next) =>
      saveEntity(id, async (base) => (await container.papers.updatePaper.setSummary(id, next, base)).summary ?? ""),
    report_section: (id, next) =>
      saveEntity(id, async (base) => (await container.report.manageReportSection.setNotes(id, next, base)).notes ?? ""),
    // A log entry is markdown, so the editor's text *is* the entry's body.
    // The kind is not ours to write: see LogbookFacade.saveEntryBody.
    log_entry: (id, next) => saveEntity(id, async (base) => (await container.logbook.saveEntryBody(id, next, base)).body),
  };
}
