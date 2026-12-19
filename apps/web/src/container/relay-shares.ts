import type { IShareRepository, IWorkspaceFs, Share } from "@weaveforge/core";
import type { wirePostgrestBackend } from "@/backend/providers/postgrest/wire-postgrest-backend";
import { collabRelayOrigin } from "@/lib/parts";
import { FileNoteShareKeys } from "@/backend/providers/files/note-share-keys";
import { FilePaperShareKeys } from "@/backend/providers/files/paper-share-keys";
import { RelayShareClient } from "@/features/sharing/infrastructure/relay-share-client";
import { RelayShareRepository, type NoteShareKeys } from "@/features/sharing/infrastructure/relay-share-repository";
import { PaperShareKeyRepository, type PaperShareKeys } from "@/features/papers/infrastructure/paper-share-key-repository";
import { seedUpdate } from "@/features/collab/domain/seed-document";
import { ShareBases, noteBringIn, type NoteBodies, type NoteBringIn } from "@/features/collab/application/bring-in";
import { ShareHistory } from "@/features/collab/application/share-history";
import type { FileNoteRepository } from "@/features/notes/infrastructure/file-note-repo";
import type { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import type { RelayLinks } from "./facades/sharing";
import { paperSummaryBodies } from "@/features/papers/infrastructure/paper-summary-bodies";
import { RelaySupervisionFeed } from "@/features/sharing/infrastructure/relay-supervision-feed";
import type { Experiment, IExperimentManager, IExperimentRepository, ISupervisionRepository } from "@weaveforge/core";
import { FileExperimentShareKeys } from "@/backend/providers/files/experiment-share-keys";
import { republishExperiments } from "@/features/sharing/infrastructure/republish-experiments";
import { rekeyOldPapers, rekeyOnSignIn } from "@/features/sharing/infrastructure/rekey-old-papers";
import { logToApp } from "@/lib/error-report/app-log";
import type { RootLike } from "@/backend/providers/files/file-entity-store";
import { migrateShareFiles, migrateShareKeyMaps } from "@/backend/providers/files/project-local-maps";
import { paperSlot } from "@/backend/providers/files/project-settings";
import { oncePerOpen } from "@/backend/providers/files/project-settings-migration";

/**
 * 0.9.8: notes share over the relay when the build names one; 0.9.12 adds a paper's
 * summary, as a note-kind copy under the paper's own key. Other shares stay on the
 * org server. Desktop, web and Android. An experiment shares as a read-only snapshot
 * (a feed under its own `exp-` key), put again after each save.
 */
export function relayShares(
  postgrest: ReturnType<typeof wirePostgrestBackend>,
  fs: IWorkspaceFs,
  notes: FileNoteRepository,
  papers: PaperShareKeys & Pick<FilePaperRepository, "getById" | "replaceSummary">,
  experiments: IExperimentRepository & IExperimentManager,
  root: RootLike,
): {
  shareRepository: IShareRepository;
  relayLinks?: RelayLinks;
  noteShareKeys?: NoteShareKeys;
  receivedRelayNotes?: () => Promise<Share[] | null | "unreachable">;
  noteBringIn?: (noteId: string) => NoteBringIn;
  paperShareKeys?: NoteShareKeys;
  paperBringIn?: (paperId: string) => NoteBringIn;
  supervisionRepository?: ISupervisionRepository;
  supervisionFeed?: RelaySupervisionFeed;
  experimentRepository?: IExperimentRepository & IExperimentManager;
  readSharedExperiment?: (key: string) => Promise<Experiment | null>;
  rekeyOldPaperShares?: () => void;
} {
  // Paper grants reach the org server through the fallback, so the paper key mapping wraps that alone.
  const orgShares = new PaperShareKeyRepository(postgrest.shareRepository, papers);
  const relayOrigin = collabRelayOrigin();
  if (!relayOrigin) return { shareRepository: orgShares };
  // 0.9.15: share keys live in each project's `.weaveforge/local/`; the old workspace maps move in first.
  const ready = oncePerOpen(
    root,
    async (open) => {
      await migrateShareKeyMaps(fs, open);
      await migrateShareFiles(fs);
    },
    "Moving share keys into project folders did not finish.",
  );
  const keys = new FileNoteShareKeys(fs, notes, undefined, ready);
  // Each item's bring-in base and copy history sit in its project's local folder too.
  const placed = (project: () => Promise<string>) => ({
    bases: new ShareBases(fs, project),
    history: new ShareHistory(fs, undefined, undefined, project),
  });
  const noteProject = (id: string) => async () => {
    const path = (await notes.pathOf(id)) ?? "";
    return path.indexOf("/") > 0 ? path.slice(0, path.indexOf("/")) : "";
  };
  const paperProject = (id: string) => async () => paperSlot(id, root).project;
  const client = new RelayShareClient({ relayOrigin, token: () => postgrest.auth.getAccessToken() });
  const paperKeys = new FilePaperShareKeys(fs, papers, root, undefined, ready);
  const summaries = paperSummaryBodies(papers);
  const seed = (bodies: NoteBodies, projectOf: typeof noteProject) => async (id: string, key: string) => {
    const body = (await bodies.getById(id))?.body ?? "";
    const { bases, history } = placed(projectOf(id));
    // The merge base for "Bring changes in" (0.9.12).
    // Only the first share starts the copy; a later grant must not log a start version.
    if (await bases.keepFirst(key, body)) await history.keep(key, "shared", body);
    return seedUpdate(body);
  };
  const relay = new RelayShareRepository({
    client,
    keys,
    seed: seed(notes, noteProject),
    papers: { keys: paperKeys, seed: seed(summaries, paperProject) },
    experiments: { keys: new FileExperimentShareKeys(fs, root, undefined, ready), snapshot: (id) => experiments.getById(id) },
    fallback: orgShares,
  });
  // Papers shared before the `pap-` prefix list as notes for their people until re-keyed.
  // The listener lives as long as the wiring, like the session's own.
  const rekey = rekeyOnSignIn(postgrest.auth, () =>
    rekeyOldPapers(
      paperKeys,
      relay,
      (error) => {
        const message = `old paper share not re-keyed: ${String(error)}`;
        // The app log is the desktop shell's; a browser keeps only the console.
        console.warn(message);
        logToApp({ level: "warn", source: "share-paper", message });
      },
      async (id) => (await papers.getById(id)) !== null,
    ),
  );
  // 0.9.12: supervisors read a student's plan and logbook from the student's relay feed.
  const supervision = new RelaySupervisionFeed({ client, fallback: postgrest.supervisionRepository });
  return {
    shareRepository: relay,
    relayLinks: relay,
    supervisionRepository: supervision,
    supervisionFeed: supervision,
    noteShareKeys: keys,
    receivedRelayNotes: () => relay.listReceivedRelayNotes(),
    noteBringIn: (noteId) => noteBringIn({ keys, notes, ...placed(noteProject(noteId)), relay: client }, noteId),
    paperShareKeys: paperKeys,
    // Each project open re-keys the old papers that project holds.
    rekeyOldPaperShares: rekey.now,
    experimentRepository: republishExperiments(
      experiments,
      (id) => relay.republishExperiment(id),
      (error) => logToApp({ level: "warn", source: "share-experiment", message: `snapshot not republished: ${String(error)}` }),
    ),
    readSharedExperiment: (key) => relay.readSharedExperiment(key),
    paperBringIn: (paperId) => noteBringIn({ keys: paperKeys, notes: summaries, ...placed(paperProject(paperId)), relay: client }, paperId),
  };
}
