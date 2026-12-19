import { loadCore, readyCore, typedCore } from "@/lib/rust-core";
import type {
  GraphDensity,
  IWorkspaceSearchIndex,
  RelatedArm,
  RelatedResult,
  SearchDoc,
  SearchHit,
  SearchQueryOptions,
  SearchSettings,
  WikiGraph,
  WorkspaceSnapshot,
} from "@weaveforge/core";
import type { PdfIndexSource } from "@weaveforge/wasm";
import {
  buildIndexInWorker,
  persistSearchIndex,
  supportsIndexWorker,
} from "../infrastructure/parts-1";
import {
  applySearchSettings,
  buildSearchIndex,
  createMiniSearchIndexFactory,
} from "../infrastructure/minisearch-index";
import { loadPdfTexts } from "../infrastructure/parts-2";
import { idbGetSearchIndex } from "../infrastructure/parts-3";
import { reconcilePdfTextFolder, removePdfTextsDurably } from "./parts-1";
import type { SemanticIndex } from "./parts-2";

// --- pdf-text-pruning ---
/**
 * The PDF text worth indexing, and the text that has to go.
 *
 * Extracted text outlives the papers it came from: nothing deletes it when a
 * paper is removed, so the store slowly becomes a corpus of documents whose
 * reader would open nothing. Reading it back without pruning means search
 * answers with hits that cannot be opened — the failure is not an error, it is a
 * result that looks fine and goes nowhere.
 *
 * Pulled out of `WorkspaceSearch` because it is the one part of the build that
 * does I/O of its own, and it is worth reading on its own terms: it *returns*
 * what survives and *deletes* what does not, in that order, so a failed write
 * leaves the read still correct for this build.
 */
export interface PdfTextForIndex {
  /** Text whose paper still exists, in stored order. */
  texts: readonly PdfIndexSource[];
  /** Pages held per paper, so a re-extraction knows what to retract. */
  pageCounts: Map<string, number>;
  /** How many orphans were deleted, for the log and for tests. */
  removed: number;
}

export async function pruneMissingPaperTexts(
  projectId: string | null,
  snapshot: WorkspaceSnapshot,
): Promise<PdfTextForIndex> {
  await reconcilePdfTextFolder(projectId);
  const stored = await loadPdfTexts(projectId);
  const { texts, pageCounts, orphanPaperIds } = readyCore().livePdfTexts(
    stored,
    snapshot.papers.map((paper) => paper.id),
  );
  if (orphanPaperIds.length) await removePdfTextsDurably(projectId, orphanPaperIds);

  return { texts, pageCounts, removed: orphanPaperIds.length };
}

// --- workspace-search ---
/**
 * Owns the lifecycle of the workspace search index: build from a snapshot,
 * persist it, and rehydrate it on the next load.
 *
 * The index is a projection of the database, not of the optional folder mirror,
 * so search works for everyone regardless of whether the folder is enabled.
 *
 * What is left here is the lifecycle and the queries. The four things this class
 * also used to hold live beside it now: the projection
 * (Rust `project_search_documents`, via `readyCore()`), the extracted-text pruning (`pdf-text-pruning.ts`),
 * the fields and their transitions (Rust `SearchIndexStateCore`, via `readyCore()`), and the
 * related-document helper (`search-result-dedupe.ts`, in wf-wasm).
 */
/** Most documents the vector arm may add to one answer. */
const SEMANTIC_MAX_HITS = 30;
/** Fallback noise floor, for an encoder that does not declare its own (MiniLM's). */
const SEMANTIC_MIN_SCORE = 0.3;

export class WorkspaceSearch {
  /**
   * The bookkeeping of the index and what it was built from (Rust
   * `SearchIndexStateCore`, exposed as the wasm class `SearchIndexState`).
   *
   * The invariant that matters is about the relationship between the index and
   * its stale kinds: a kind stays marked stale until a refresh that *read*
   * successfully has replaced its documents.
   */
  private readonly state = new (readyCore().SearchIndexState)();
  /** The keyword index. JS handle, so it stays here rather than in the wasm state. */
  private index: IWorkspaceSearchIndex | null = null;
  /** The link graph, rebuilt whenever notes or papers are stale. */
  private graph: WikiGraph | null = null;
  /** Link density of `graph`, for `graphStats`. */
  private density: GraphDensity | null = null;
  /**
   * The extracted PDF texts, for re-projecting the semantic corpus. Held only
   * while that arm uses them: null otherwise, and read back from storage when
   * it next asks, so a reader who never turns it on keeps no second copy.
   */
  private pdfTexts: readonly PdfIndexSource[] | null = null;
  private building: Promise<IWorkspaceSearchIndex> | null = null;
  /** The last refresh in line; the next one waits for it. */
  private refreshing: Promise<void> = Promise.resolve();
  /** Bumped by `invalidate`, so a build started before it is not adopted. */
  private generation = 0;
  private settings: SearchSettings | undefined;
  /** The optional semantic arm; null unless the user turned it on. */
  private semantic: SemanticIndex | null = null;
  /**
   * Called after the semantic arm re-embedded something, so its owner can
   * persist the vectors. Without it a reload would find the stored revision
   * stale and re-embed the whole corpus to catch up with one edited note.
   */
  onSemanticChanged: (() => void) | null = null;
  /** Serializes slice-based indexing so concurrent calls never interleave. */
  private indexSliceQueue: Promise<void> = Promise.resolve();
  /** Per-document prints of what is indexed, so a refresh skips unchanged ones. */
  private prints: ReadonlyMap<string, string> = new Map();
  /** The project id `this.index` was built for, so a project switch cannot reuse stale results. */
  private builtForProject: string | null | undefined = undefined;
  /** The index worker failed to start, so the last build ran on the main thread. */
  private workerFailed = false;

  constructor(
    private readonly deps: {
      snapshot(): Promise<WorkspaceSnapshot>;
      projectId(): string | null;
      /**
       * Saved ranking preferences. Read lazily at build time rather than
       * pushed in at startup: settings live behind auth, and the container is
       * constructed before there is a session to read them with.
       */
      loadSettings?(): Promise<SearchSettings | undefined>;
    },
  ) {}

  get ready(): boolean {
    return this.state.ready;
  }

  /**
   * Build or rehydrate the index. Concurrent callers share one build — every
   * screen mounting at once must not each tokenize the whole corpus.
   */
  async ensure(): Promise<IWorkspaceSearchIndex> {
    if (this.index && this.builtForProject !== this.deps.projectId()) {
      this.invalidate();
    }
    if (this.index) {
      await this.refreshStale();
      return this.index;
    }
    if (this.building) return this.building;

    const generation = this.generation;
    const projectId = this.deps.projectId();
    const building: Promise<IWorkspaceSearchIndex> = this.build()
      .then((index) => {
        // Invalidated while building: this index read the old corpus, so it
        // is dropped and the next build (shared or new) answers instead.
        if (generation !== this.generation) return this.ensure();
        this.index = index;
        this.builtForProject = projectId;
        this.state.adopt(this.state.documentCount);
        return index;
      })
      .finally(() => {
        if (this.building === building) this.building = null;
      });
    this.building = building;
    return building;
  }

  private async build(): Promise<IWorkspaceSearchIndex> {
    const projectId = this.deps.projectId();

    // Without this, saved weights only took effect after the user revisited
    // settings and pressed save — a preference silently ignored on every fresh
    // load is worse than not offering it.
    if (this.settings === undefined && this.deps.loadSettings) {
      this.settings = await this.deps.loadSettings().catch(() => undefined);
    }

    const snapshot = await this.deps.snapshot();
    // The graph is needed on this side regardless: it drives the related-panel
    // cascade, not only ranking, and it is cheap next to tokenizing.
    this.graph = typedCore().buildWikiGraph(snapshot);
    this.density = typedCore().graphDensity(this.graph);

    const pruned = await pruneMissingPaperTexts(projectId, snapshot);
    if (this.pdfTexts) this.pdfTexts = pruned.texts;
    this.state.replacePdfPageCounts(pruned.pageCounts);

    // Try the cache before building anything. Its revision has to match the
    // corpus, which means projecting to compute one — cheap next to the build,
    // and the check is what stops a stale index answering with deleted rows.
    const core = await loadCore();
    const docs = this.projectDocuments(snapshot, pruned.texts);
    const revision = core.searchRevision(docs);
    // PDF pages are never refreshed this way (see Rust `search_index_state`).
    this.prints = readyCore().diffRefreshPlan(new Map(), [], docs.filter((doc) => doc.kind !== "pdf")).prints;
    const cached = await idbGetSearchIndex(projectId);
    if (cached) {
      const restored = createMiniSearchIndexFactory(core).load(cached, revision);
      if (restored) {
        this.state.documentCount = docs.length;
        applySearchSettings(restored, this.settings);
        return restored;
      }
    }

    if (supportsIndexWorker()) {
      try {
        return await this.buildViaWorker(snapshot, projectId);
      } catch (error) {
        // A worker that cannot start is not a reason to leave search broken;
        // the in-thread path below still works, it merely blocks. Say so, or a
        // worker that never loads the WASM core goes unnoticed.
        console.warn("Search index worker failed; indexing on the main thread", error);
        this.workerFailed = true;
      }
    }

    this.state.documentCount = docs.length;
    const index = buildSearchIndex(core, docs, revision, this.settings);
    void persistSearchIndex(projectId, () => index.serialize(), docs.length);
    return index;
  }

  /**
   * Build in a worker, then rehydrate here.
   *
   * Rehydrating a serialized index is 17–45× cheaper than tokenizing the corpus
   * to produce one — measured across 1 000 to 15 000 documents. That ratio is
   * why the split is worth the structured clone it costs: the main thread pays
   * the cheap half and the expensive half happens where nothing is waiting on it.
   */
  private async buildViaWorker(
    snapshot: WorkspaceSnapshot,
    projectId: string | null,
  ): Promise<IWorkspaceSearchIndex> {
    const built = await buildIndexInWorker(snapshot, projectId, this.settings);
    const core = await loadCore();
    const index = createMiniSearchIndexFactory(core).load(built.serialized, built.revision);
    if (!index) throw new Error("The built index could not be rehydrated.");

    applySearchSettings(index, this.settings);
    this.state.documentCount = built.documentCount;
    this.state.replacePdfPageCounts(new Map(built.pdfPageCounts));
    void persistSearchIndex(projectId, () => built.serialized, built.documentCount);
    return index;
  }

  /** Project the snapshot the same way the worker does. See `projectSearchDocuments`. */
  private projectDocuments(snapshot: WorkspaceSnapshot, pdfTexts: readonly PdfIndexSource[]): SearchDoc[] {
    return readyCore().projectSearchDocuments(snapshot, this.graph, pdfTexts);
  }

  /**
   * A write happened; note which kinds it can have changed.
   *
   * The work happens on the next `ensure()`, which is what every screen calls
   * before it searches. An unmapped resource type distrusts the whole index —
   * see the wasm `SearchIndexState.markStale`.
   */
  markStale(resourceType: string | undefined): void {
    if (!this.state.markStale(resourceType)) return;
    // The state forgot the index; the graph goes with it, since degrees were its.
    this.index = null;
    this.graph = null;
    this.density = null;
  }

  /**
   * Bring stale kinds back in line, leaving everything else alone.
   *
   * The snapshot read is not the cost it looks like: repository caches are
   * cleared per resource type on write, so only the repository that changed
   * actually goes to the network. What this avoids is the expensive half —
   * re-tokenizing PDF page text, which is most of the index and is untouched by
   * editing a note.
   *
   * Refreshes run one after another, like `building` is shared: two at once
   * could land out of order and leave the older snapshot indexed (P2-231).
   * Each reads the stale kinds only when its turn comes.
   */
  private refreshStale(): Promise<void> {
    const run = this.refreshing.then(() => this.refreshStaleNow());
    this.refreshing = run.catch(() => undefined);
    return run;
  }

  private async refreshStaleNow(): Promise<void> {
    const index = this.index;
    const kinds = this.state.pendingStale();
    if (!index || kinds.length === 0) return;

    const snapshot = await this.deps.snapshot();
    // Links change with notes and papers, so the graph is rebuilt whenever one
    // of those is stale — degrees are a ranking input for every kind.
    if (kinds.some((kind) => kind === "note" || kind === "paper")) {
      this.graph = typedCore().buildWikiGraph(snapshot);
      this.density = typedCore().graphDensity(this.graph);
    }
    const wanted = new Set(kinds);
    // No PDF text: `pdf` is never a stale kind (see Rust `search_index_state`).
    const fresh = readyCore().projectSearchDocuments(snapshot, this.graph, []).filter((doc) =>
      wanted.has(doc.kind),
    );

    // Retract first: a note that was deleted has no fresh document to overwrite
    // it, and would otherwise keep answering queries.
    // Only what changed is re-tokenized: an edit to one note leaves the rest.
    const before = index.idsOfKind(kinds);
    const diff = readyCore().diffRefreshPlan(this.prints, before, fresh);
    index.remove(diff.remove);
    index.add(diff.add);
    this.prints = diff.prints;
    this.state.documentCount += fresh.length - before.length;

    // Last, and only the kinds actually refreshed — the whole point of the pair
    // of calls. See `SearchIndexState.settleStale`.
    this.state.settleStale(kinds);

    // The keyword index was the only thing kept current here; the semantic arm
    // kept the vectors of whatever existed when it was switched on, so a new or
    // edited note was invisible to meaning-search until the next full rebuild.
    this.syncSemantic(fresh, (id) => {
      const kind = readyCore().kindOfId(id);
      return kind !== undefined && (wanted as ReadonlySet<string>).has(kind);
    });
  }

  /** Background re-embed of one slice; failures cost freshness, never search. */
  private syncSemantic(docs: readonly SearchDoc[], owns: (docId: string) => boolean): void {
    const semantic = this.semantic;
    if (!semantic?.ready) return;
    void semantic
      .sync(docs, owns)
      .then((changed) => {
        if (changed && this.semantic === semantic) this.onSemanticChanged?.();
      })
      .catch(() => undefined);
  }

  /**
   * A stored document rebuilt as a hit, by `${kind}:${entityId}` id.
   *
   * What related-document lookup needs: it ranks ids, and the title and href a
   * result is rendered with live in the index. Searching for the id instead
   * finds nothing — an id is not text anyone wrote — and leaves the caller
   * showing a raw uuid.
   */
  hitById(id: string): SearchHit | null {
    return this.index?.hitById(id) ?? null;
  }

  /** Synchronous query; returns nothing until the index is ready. */
  search(query: string, options?: SearchQueryOptions): readonly SearchHit[] {
    const index = this.index;
    return index ? index.search(query, options) : [];
  }

  /**
   * Attach or detach the semantic arm.
   *
   * Passed in rather than constructed here: building one downloads a model, and
   * that is a decision for the settings screen to make and for this class to
   * merely use.
   */
  setSemanticIndex(semantic: SemanticIndex | null): void {
    this.semantic = semantic;
    if (!semantic) this.pdfTexts = null;
  }

  get semanticReady(): boolean {
    return this.semantic?.ready ?? false;
  }

  /**
   * The corpus as it stands now, for the semantic arm to embed.
   *
   * Projected on demand rather than kept from the build, which is a correctness
   * fix before it is a memory one. The kept copy went stale the moment anything
   * was refreshed — `refreshStale` and `indexPdf` add documents to the keyword
   * index and neither touched it — and the vector store's revision is derived
   * from this projection, so a stale copy produced a revision matching vectors
   * built from older text: a note added after the build could never be found by
   * the semantic arm, and nothing anywhere said so.
   *
   * Dropping the copy is what makes re-enabling work, too. The audit's patch
   * cleared it when the arm was switched off, which broke turning it back on:
   * `ensure()` returns the existing index without rebuilding, so there would
   * have been nothing left to embed and the arm would answer nothing.
   *
   * It is also a second copy of every note body and paper abstract, held for the
   * life of the tab, for a feature most readers never switch on.
   */
  async projectionForSemantic(): Promise<readonly SearchDoc[]> {
    const snapshot = await this.deps.snapshot();
    this.pdfTexts ??= (await pruneMissingPaperTexts(this.deps.projectId(), snapshot)).texts;
    return this.projectDocuments(snapshot, this.pdfTexts);
  }

  /**
   * Keyword and semantic results, fused.
   *
   * Async because embedding the query is a forward pass through the encoder.
   * The synchronous `search` stays for callers that type into a palette on
   * every keystroke; this is for the ones that can await an answer.
   *
   * With no semantic arm this is the keyword ranking, unchanged — the fusion
   * has to be invisible when there is nothing to fuse, or turning the feature
   * off would quietly become a different product.
   */
  async searchHybrid(query: string, options: SearchQueryOptions = {}): Promise<readonly SearchHit[]> {
    const keyword = this.search(query, options);
    const semantic = this.semantic;
    if (!semantic?.ready) return keyword;

    let nearest: { id: string; score: number }[] = [];
    try {
      // Capped and floored. The fused list is also a *filter* (the papers list
      // shows only what it returns), and with MiniLM nearly every document in a
      // topical corpus clears the index's 0.2 floor — asking for 500 made every
      // query "match" most of the library. The floor is the encoder's own
      // (see `embedding-models.ts`): cosine scales differ by model.
      // A confident best hit also keeps its next few neighbours; see `gateVectorHits`.
      nearest = typedCore().gateVectorHits(
        await semantic.search(query, Math.min(options.limit ?? 30, SEMANTIC_MAX_HITS)),
        semantic.minScore ?? SEMANTIC_MIN_SCORE,
      );
    } catch {
      // The encoder failing is not a reason to return nothing; the keyword arm
      // is the one that always works.
      return keyword;
    }

    // Semantic hits are ids; the stored fields live in the keyword index, so a
    // document it does not hold cannot be rendered and is dropped.
    const known = new Map(keyword.map((hit) => [hit.id, hit]));
    // The vector arm knows nothing of `kinds`; without this filter a list asking
    // for papers was handed notes and annotations the keyword arm had excluded.
    const kinds = options.kinds ? new Set<string>(options.kinds) : null;
    const vectorHits = nearest.flatMap((hit) => {
      const existing = known.get(hit.id);
      if (existing) return [existing];
      const rebuilt = this.index?.hitById(hit.id);
      if (!rebuilt || (kinds && !kinds.has(rebuilt.kind))) return [];
      return [rebuilt];
    });

    // The keyword arm as fused is stricter than the one shown without vectors:
    // function words out, and a hit must match half of what is left. Measured
    // on 98 queries this is the difference between fusion hurting and helping
    // (see `hybrid-fusion.ts`).
    const core = await loadCore();
    const content = typedCore().stripStopwords(query);
    const fusedKeyword = typedCore().coveredHits(
      content === query ? keyword : this.search(content, options),
      typedCore().queryTermCount(core.indexTermsOf(content)),
    ).map((hit) => known.get(hit.id) ?? hit);

    // Keyword first, so its excerpt is the one that survives fusion.
    return core.fuseRankings(
      [{ items: fusedKeyword }, { items: vectorHits, weight: typedCore().HYBRID_VECTOR_WEIGHT }],
      (hit) => hit.id,
      { limit: options.limit ?? 30 },
    );
  }

  /**
   * Apply ranking preferences. Scoring reads them per query, so this takes
   * effect immediately — retokenizing the corpus for a weight change would be
   * a rebuild the user has no reason to wait for.
   */
  setSettings(settings: SearchSettings | undefined): void {
    this.settings = settings;
    if (this.index) applySearchSettings(this.index, settings);
  }

  /**
   * Documents related to a seed. Tries graph expansion, then lexical
   * similarity, then shared tags — the arm is reported so the UI can explain a
   * thin result instead of leaving it puzzling.
   */
  related(seedId: string, limit = 8): RelatedResult[] {
    if (!this.graph || !this.index) return [];
    const index = this.index;
    // Asked for more than will be shown, so that folding duplicates below
    // does not leave the list short.
    const found = readyCore().findRelated(seedId, {
      graph: this.graph,
      // More-like-this: search the seed's own title, which is the one piece of
      // its text available without holding the corpus in memory here. The id
      // is `kind:uuid`, so the title has to come from the index — searching
      // the uuid matched hex fragments of random PDF pages.
      lexical: (id, max) => {
        const seed = index.hitById(id);
        if (!seed) return [];
        return readyCore().collapseToEntities(
          index.search(seed.title, { limit: max * 8 }),
          seed,
          (hit) => index.hitById(`paper:${hit.entityId}`)?.id ?? null,
        ).slice(0, max);
      },
    }, limit * 2);
    return readyCore().distinctRelated(found, (id) => index.hitById(id), limit, seedId);
  }

  /**
   * `related`, with documents close in meaning added to it.
   *
   * Links and wording each find a kind of related document; meaning finds
   * another — a note titled "Tuesday" whose body is about attention heads has
   * no title words to match and may have no links yet. So when the semantic arm
   * is on, the seed's nearest passages by meaning are fused with whatever links
   * or wording found. Graph answers used to be returned untouched, which hid
   * every semantically close paper on any seed with three links; now they are
   * fused too, and each entry says which methods found it (`arms`), so a
   * reader can tell a linked paper from one that is only about the same thing.
   */
  async relatedHybrid(seedId: string, limit = 8): Promise<RelatedResult[]> {
    const base = this.related(seedId, limit);
    const semantic = this.semantic;
    const index = this.index;
    if (!semantic?.ready || !index) return base;

    const seed = index.hitById(seedId);
    if (!seed) return base;
    // The seed's own vectors when it has them; its title embedded as a query
    // when it does not (a document added since the arm last synced).
    let nearest = semantic.nearestTo(seedId, limit * 8);
    if (nearest.length === 0) {
      try {
        nearest = await semantic.search(seed.title, limit * 8);
      } catch {
        return base;
      }
    }
    const hits = nearest.flatMap((hit) => {
      const doc = index.hitById(hit.id);
      return doc ? [{ ...doc, score: hit.score }] : [];
    });
    const vector = readyCore().collapseToEntities(hits, seed, (hit) => index.hitById(`paper:${hit.entityId}`)?.id ?? null);
    if (vector.length === 0) return base;

    const baseArm = new Map(base.map((hit) => [hit.id, hit.arm]));
    const byMeaning = new Map(vector.map((hit) => [hit.id, hit.score]));
    const fused = (await loadCore()).fuseRankings([{ items: base }, { items: vector }], (hit) => hit.id, { limit: limit * 2 });
    const results = fused.map((hit) => {
      const arms: RelatedArm[] = [];
      const found = baseArm.get(hit.id);
      if (found) arms.push(found);
      const similarity = byMeaning.get(hit.id);
      if (similarity !== undefined) arms.push("semantic");
      return { id: hit.id, score: hit.score, arm: arms[0] ?? "semantic", arms, similarity };
    });
    return readyCore().distinctRelated(results, (id) => index.hitById(id), limit, seedId, (kept, dropped) => {
      for (const arm of dropped.arms) if (!kept.arms.includes(arm)) kept.arms.push(arm);
      if (dropped.similarity !== undefined && (kept.similarity ?? -1) < dropped.similarity) kept.similarity = dropped.similarity;
    });
  }

  /** The link graph behind ranking and related-document lookup. */
  get wikiGraph(): WikiGraph | null {
    return this.graph;
  }

  /**
   * How connected the workspace is. Worth surfacing: on a sparse graph the
   * related-documents cascade falls back to lexical, and that is a fact about
   * the workspace rather than a bug.
   */
  get graphStats(): GraphDensity | null {
    return this.density;
  }

  /**
   * Fold a freshly extracted PDF into the live index.
   *
   * Opening a PDF extracts its pages for the in-document search bar anyway;
   * this makes that text findable straight away instead of on the next reload.
   * The paper's existing pages are retracted first, so a re-extraction replaces
   * rather than accumulates.
   *
   * The result is deliberately not written to the index cache. Its revision is
   * computed from the corpus a build read, and an incremental change no longer
   * matches it — the next build will read the same text from storage and
   * produce a cache entry that is honestly labelled.
   */
  indexPdf(source: PdfIndexSource): void {
    if (!this.index) return;
    const previous = this.retractPdf(this.index, source);
    const docs = this.pdfDocs(source);
    this.index.add(docs);
    this.commitPdf(source, previous, docs);
  }

  /**
   * Remove a paper's PDF pages from `index`; returns how many it had. Ids are
   * generated for every page slot: pages too short to index were never added,
   * and removing an id that is not there is a no-op.
   */
  private retractPdf(index: IWorkspaceSearchIndex, source: PdfIndexSource): number {
    const previous = this.state.pdfPageCount(source.paperId);
    index.remove(readyCore().pdfDocIdsFor(source.paperId, Math.max(previous, source.pages.length)));
    return previous;
  }

  private pdfDocs(source: PdfIndexSource): SearchDoc[] {
    const degrees = this.graph ? typedCore().graphDegrees(this.graph) : undefined;
    return readyCore().toPdfSearchDocs([source], degrees);
  }

  /** Record a PDF just added to the index, and pass it to the semantic arm. */
  private commitPdf(source: PdfIndexSource, previous: number, docs: SearchDoc[]): void {
    this.state.setPdfPageCount(source.paperId, source.pages.length);
    // Recorded as well as indexed, while the semantic arm holds texts, so that
    // a re-projection reproduces what the index holds: without it, text indexed here would be missing from the
    // semantic arm's corpus until the next full build read it back from storage.
    if (this.pdfTexts) this.pdfTexts = [...this.pdfTexts.filter((s) => s.paperId !== source.paperId), source];
    this.state.documentCount = this.state.documentCount - previous + docs.length;
    // The `#` keeps paper `p1` from claiming the passages of paper `p10`.
    const prefix = `${readyCore().pdfIdPrefix(source.paperId)}#`;
    this.syncSemantic(docs, (id) => id.startsWith(prefix));
  }

  /**
   * Fold a freshly extracted PDF into the live index in cooperative slices so
   * tokenizing many pages yields the main thread instead of stalling the UI.
   *
   * `isCancelled` (P2-202): a run cancelled before it starts touches nothing; one
   * cancelled midway stops waiting and adds the rest at once, so the index is
   * never left with half a paper.
   */
  async indexPdfInSlices(
    source: PdfIndexSource,
    yieldToHost: () => Promise<void>,
    pagesPerSlice = 4,
    isCancelled: () => boolean = () => false,
  ): Promise<void> {
    const run = async () => {
      const initialIndex = this.index;
      if (!initialIndex || isCancelled()) return;

      const previous = this.retractPdf(initialIndex, source);
      const docs = this.pdfDocs(source);
      const sliceSize = Math.max(1, pagesPerSlice);

      for (let i = 0; i < docs.length; i += sliceSize) {
        if (i > 0 && !isCancelled()) {
          await yieldToHost();
          if (this.index !== initialIndex) return;
        }
        initialIndex.add(docs.slice(i, i + sliceSize));
      }

      if (this.index !== initialIndex) return;
      this.commitPdf(source, previous, docs);
    };

    const next = this.indexSliceQueue.then(run, run);
    this.indexSliceQueue = next.then(() => {}, () => {});
    return next;
  }

  /**
   * How big the index is, and whether it is past the size a browser holds
   * comfortably.
   *
   * Surfaced rather than enforced. Silently truncating someone's corpus would
   * make search quietly wrong; telling them the index is large lets them decide
   * whether to stop indexing whole PDFs.
   */
  get corpusSize(): { documents: number; large: boolean } {
    const documents = this.state.documentCount;
    return { documents, large: readyCore().isLargeCorpus(documents) };
  }

  /** True when the index worker could not start and the build blocked the page instead. */
  get builtOnMainThread(): boolean {
    return this.workerFailed;
  }

  /** Drop the in-memory index so the next `ensure()` rebuilds it. */
  invalidate(): void {
    // A build in flight read the old corpus; it must not be adopted or shared.
    this.generation += 1;
    this.building = null;
    this.state.forget();
    this.index = null;
    this.builtForProject = undefined;
    this.pdfTexts = null;
    this.graph = null;
    this.density = null;
    this.prints = new Map();
  }
}
