/**
 * Library pins from files. A paper in the folder is pinned by its `pinned: true`
 * frontmatter property, so the pin follows the paper through renames. Every other
 * pin is one row of the open project's `<project>/.weaveforge/library-pins.json` (0.9.15),
 * so pins move, sync and go to the trash with the project.
 */
import type { ILibraryPinRepository, IWorkspaceFs, LibraryPin, NewLibraryPinInput, ShareableType } from "@weaveforge/core";
import type { FilePaperRepository } from "@/features/papers/infrastructure/file-paper-repository";
import { changeJsonRows, readJsonRows, type JsonRow } from "@/lib/json-rows-file";
import type { RootLike } from "./file-entity-store";
import { activeOrNone } from "./project-settings";

/** The slice of `FilePaperRepository` this needs. */
export type PinnablePapers = Pick<FilePaperRepository, "listPinnedIds" | "setPinned">;

/** 0.9.14 kept every project's pins in one workspace file. */
const LEGACY_PINS = ".weaveforge/library-pins.json";

export function libraryPinsPath(project: string): string {
  return `${project}/.weaveforge/library-pins.json`;
}

/**
 * Moves the 0.9.14 workspace pins into `open`, the first project opened after the update (the old
 * rows say no project). A pin already in the project wins; with no project open the rows wait.
 */
export async function migrateLibraryPins(fs: IWorkspaceFs, open: string): Promise<void> {
  if (!open) return;
  const { text, rows } = await readJsonRows(fs, LEGACY_PINS);
  if (text === null) return;
  if (rows.length > 0) {
    await changeJsonRows(fs, libraryPinsPath(open), (have) => [
      ...have,
      ...rows.filter((row) => !have.some((kept) => isPin(kept, String(row.resourceType), String(row.resourceId)))),
    ]);
  }
  await fs.remove(LEGACY_PINS);
}

/** Files mode has one local user and one project per folder, so these stay empty. */
const LOCAL = "";

const isPin = (row: JsonRow, type: string, id: string) => row.resourceType === type && row.resourceId === id;

export class FileLibraryPinRepository implements ILibraryPinRepository {
  constructor(
    private readonly papers: PinnablePapers,
    private readonly fs: IWorkspaceFs,
    private readonly active: RootLike,
    /** Awaited first: moves the 0.9.14 workspace pins into the open project. */
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async pin(input: NewLibraryPinInput & { id?: string; createdAt?: string }): Promise<LibraryPin> {
    await this.ready();
    const { ownerId, resourceId, resourceType } = input;
    if (resourceType === "paper" && (await this.papers.setPinned(resourceId, true))) {
      return { id: resourceId, userId: LOCAL, projectId: LOCAL, resourceType, resourceId, ownerId, createdAt: "" };
    }
    const path = this.path();
    if (!path) throw new Error("Open a project to pin this.");
    let saved = null as LibraryPin | null;
    await changeJsonRows(this.fs, path, (rows) => {
      const previous = rows.find((row) => isPin(row, resourceType, resourceId));
      const row = previous ?? {
        id: input.id ?? `library-pin-${crypto.randomUUID()}`,
        resourceType,
        resourceId,
        ownerId,
        createdAt: input.createdAt ?? new Date().toISOString(),
      };
      saved = toPin(row);
      return previous ? rows : [...rows, row];
    });
    return saved!;
  }

  async unpin(resourceType: ShareableType, resourceId: string): Promise<void> {
    await this.ready();
    if (resourceType === "paper") await this.papers.setPinned(resourceId, false);
    const path = this.path();
    if (!path) return;
    const { rows } = await readJsonRows(this.fs, path);
    if (!rows.some((row) => isPin(row, resourceType, resourceId))) return;
    await changeJsonRows(this.fs, path, (all) =>
      all.filter((row) => !isPin(row, resourceType, resourceId)),
    );
  }

  async listForProject(): Promise<LibraryPin[]> {
    await this.ready();
    const own = (await this.papers.listPinnedIds()).map((id) => toPin({ id, resourceType: "paper", resourceId: id }));
    const path = this.path();
    const { rows } = path ? await readJsonRows(this.fs, path) : { rows: [] };
    const ownIds = new Set(own.map((pin) => pin.resourceId));
    return [...own, ...rows.map(toPin).filter((p) => p.resourceType !== "paper" || !ownIds.has(p.resourceId))];
  }

  async isPinned(resourceType: ShareableType, resourceId: string): Promise<boolean> {
    return (await this.listForProject()).some((p) => p.resourceType === resourceType && p.resourceId === resourceId);
  }

  /** The open project's pins file; "" with no project open. */
  private path(): string {
    const open = activeOrNone(this.active);
    return open ? libraryPinsPath(open) : "";
  }
}

function toPin(row: JsonRow): LibraryPin {
  return {
    id: String(row.id),
    userId: LOCAL,
    projectId: LOCAL,
    resourceType: row.resourceType as ShareableType,
    resourceId: String(row.resourceId),
    ownerId: typeof row.ownerId === "string" ? row.ownerId : LOCAL,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
  };
}
