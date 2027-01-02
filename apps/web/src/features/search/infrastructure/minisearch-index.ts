import { type IWorkspaceSearchIndex, type IWorkspaceSearchIndexFactory, type SearchDoc, type SearchHit, type SearchSettings, type SearchKind, type SearchQueryOptions } from "@weaveforge/core";
import type { MiniSearchDocs } from "@weaveforge/wasm";
import type { RustCore } from "@/lib/rust-core";

/** The Rust core calls this index makes that depend on the injected core. */
type SearchCore = Pick<RustCore, "parseQuery" | "MiniSearchDocs">;

/**
 * BM25+ index over the workspace snapshot. Indexing, ranking, filters, document
 * boosts, fuzzy retry and excerpts all run in Rust (`MiniSearchDocs`); this
 * class only feeds it documents and persists them.
 */

/**
 * Bumped whenever the indexed shape or tuning changes. A persisted index from a
 * different schema is discarded rather than migrated: rebuilding costs a few
 * hundred milliseconds, whereas a subtly mismatched index returns wrong results
 * indefinitely with no visible symptom.
 *
 * 4: terms come from the Rust tokenizer (P1.8).
 * 5: the engine stores no fields; the text is kept once, in the Rust store.
 * 6: the engine is an object in the payload, so a load parses the JSON once.
 * 7: BM25+ inverted index lives in Rust (MiniSearchDocs), no JS MiniSearch
 */
export const SEARCH_SCHEMA_VERSION = 7;

interface PersistedIndex {
  schemaVersion: number;
  revision: string;
  /** The stored documents; a load re-indexes them in Rust. */
  docs: Record<string, StoredFields>;
}

/**
 * The fields kept per document, in the order the persisted snapshot writes
 * them. Holds every `SEARCH_FIELDS` entry, since the Rust index reads them.
 */
const STORED_FIELDS = [
  "kind", "entityId", "title", "aliases", "headings", "href", "updatedAt", "degree", "path", "tags", "body", "page",
] as const satisfies readonly (keyof SearchDoc)[];

type StoredFields = Pick<SearchDoc, (typeof STORED_FIELDS)[number]>;

/** What the Rust store takes: the stored fields plus the id and the parsed `updatedAt`. */
type DocRecordInput = StoredFields & { id: string; updatedMs: number | null };

function storedFieldsOf(doc: SearchDoc): StoredFields {
  const out: Record<string, unknown> = {};
  for (const field of STORED_FIELDS) out[field] = doc[field];
  return out as StoredFields;
}

function recordOf(id: string, fields: StoredFields): DocRecordInput {
  const updatedMs = Date.parse(fields.updatedAt);
  return { ...fields, id, updatedMs: Number.isNaN(updatedMs) ? null : updatedMs };
}

/** Thin wrapper over the Rust store, which indexes, ranks, filters and builds excerpts. */
class MiniSearchWorkspaceIndex implements IWorkspaceSearchIndex {
  /** User ranking preferences; defaults apply when unset. */
  settings: SearchSettings | undefined;
  private disposed = false;

  constructor(
    private readonly core: SearchCore,
    private readonly store: MiniSearchDocs,
    public revision: string,
  ) {}

  replaceAll(docs: readonly SearchDoc[]): void {
    this.store.clear();
    this.add(docs);
  }

  add(docs: readonly SearchDoc[]): void {
    this.store.put(docs.map((doc) => recordOf(doc.id, storedFieldsOf(doc))));
  }

  idsOfKind(kinds: readonly SearchKind[]): string[] {
    return this.store.idsOfKind(kinds) as string[];
  }

  hitById(id: string): SearchHit | null {
    return this.store.hitById(id) as SearchHit | null;
  }

  remove(ids: readonly string[]): void {
    for (const id of ids) this.store.remove(id);
  }

  search(query: string, options: SearchQueryOptions = {}): readonly SearchHit[] {
    const parsed = this.core.parseQuery(query);
    const limit = Math.max(1, Math.min(options.limit ?? 30, 200));
    // Caller-supplied kinds and `kind:` in the query intersect in the store — a
    // screen scoped to notes must not be widened by typing `kind:paper`.
    const kinds = options.kinds ?? null;
    // One call: an empty query finds nothing, a filter-only query lists matches by
    // document boost, anything else is ranked, filtered, retried once with one
    // more edit per term when nothing matched ("nerual" → "neural"), and excerpted.
    return this.store.search(
      parsed, kinds, limit, Date.now(), !!options.excerpts, options.prefix !== false, options.fuzzy,
    ) as SearchHit[];
  }

  /** Apply ranking preferences; the store keeps them. */
  applySettings(settings: SearchSettings | undefined): void {
    this.settings = settings;
    this.store.setSettings(settings);
  }

  serialize(): string {
    const payload: PersistedIndex = {
      schemaVersion: SEARCH_SCHEMA_VERSION,
      revision: this.revision,
      docs: Object.fromEntries(this.store.entries() as [string, StoredFields][]),
    };
    return JSON.stringify(payload);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.store.free();
  }
}

/** Serialize documents into the persisted schema without building a WASM index. */
export function serializeSearchDocs(docs: readonly SearchDoc[], revision: string): string {
  const payload: PersistedIndex = {
    schemaVersion: SEARCH_SCHEMA_VERSION,
    revision,
    docs: Object.fromEntries(docs.map((doc) => [doc.id, storedFieldsOf(doc)])),
  };
  return JSON.stringify(payload);
}

/** Factory bound to the Rust core that indexes and parses for this index. */
export function createMiniSearchIndexFactory(core: SearchCore): IWorkspaceSearchIndexFactory {
  return {
    create(docs: readonly SearchDoc[]): IWorkspaceSearchIndex {
      const index = new MiniSearchWorkspaceIndex(core, new core.MiniSearchDocs(), "");
      index.replaceAll(docs);
      return index;
    },

    /**
     * Rehydrate a cached index. Returns null — meaning "rebuild" — whenever the
     * payload cannot be trusted: wrong schema, stale corpus, or malformed JSON.
     * Failing closed here is the difference between a slow first query and a
     * search box that quietly serves deleted documents.
     */
    load(serialized: string, revision: string): IWorkspaceSearchIndex | null {
      try {
        const payload = JSON.parse(serialized) as PersistedIndex;
        if (payload.schemaVersion !== SEARCH_SCHEMA_VERSION) return null;
        if (payload.revision !== revision) return null;

        const store = new core.MiniSearchDocs();
        store.put(Object.entries(payload.docs ?? {}).map(([id, fields]) => recordOf(id, fields)));
        return new MiniSearchWorkspaceIndex(core, store, payload.revision);
      } catch {
        return null;
      }
    },
  };
}

/** Build an index and stamp it with the corpus revision. */
export function buildSearchIndex(
  core: SearchCore,
  docs: readonly SearchDoc[],
  revision: string,
  settings?: SearchSettings,
): IWorkspaceSearchIndex {
  const index = createMiniSearchIndexFactory(core).create(docs) as MiniSearchWorkspaceIndex;
  index.revision = revision;
  index.applySettings(settings);
  return index;
}

/** Apply new ranking preferences without rebuilding the index. */
export function applySearchSettings(index: IWorkspaceSearchIndex, settings?: SearchSettings): void {
  (index as MiniSearchWorkspaceIndex).applySettings(settings);
}
