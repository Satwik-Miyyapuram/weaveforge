import { readyCore, typedCore } from "@/lib/rust-core";
import { type NewPaperInput, type Paper, paperInputWithoutNulls } from "@weaveforge/core";
import type { ZoteroSyncResult } from "../domain/zotero";
import type { ZoteroCredentialsProvider } from "./parts-2";

export type { ZoteroSyncResult } from "../domain/zotero";

// --- zotero-web-api ---
/** Browser-only Zotero Web API helpers. Keep decrypted credentials out of app routes. */
const ZOTERO_API_ORIGIN = "https://api.zotero.org";

export interface ZoteroCreator {
  firstName?: string;
  lastName?: string;
  name?: string;
}

/** The item fields WeaveForge reads. Zotero returns many more; these are ours. */
export interface ZoteroItemData {
  key?: string;
  itemType?: string;
  /** Present on child items; the key of the bibliography entry they belong to. */
  parentItem?: string;
  title?: string;
  creators?: ZoteroCreator[];
  publicationTitle?: string;
  date?: string;
  DOI?: string;
  url?: string;
  abstractNote?: string;
  extra?: string;
  tags?: { tag?: string }[];
}

/** True when the item hangs off a paper — an attachment, note or annotation. */
export function isChildItem(d: ZoteroItemData): boolean {
  return typedCore().isZoteroChildItem(d);
}

/**
 * Zotero's own settings page shows a bare user id ("123456"), so that is what
 * people paste. The API needs a library *path*: `users/<id>` or `groups/<id>`.
 * Anything else is `undefined`.
 */
export function normalizeZoteroLibrary(library: string | undefined): string | undefined {
  return typedCore().normalizeZoteroLibrary(library);
}

export function zoteroLibraryUrl(library: string, apiOrigin = ZOTERO_API_ORIGIN): string {
  return typedCore().zoteroLibraryUrl(library, apiOrigin);
}

export function zoteroHeaders(apiKey: string): Record<string, string> {
  return typedCore().zoteroHeaders(apiKey);
}

/** Zotero's maximum page size for item reads. */
const ZOTERO_PAGE = 100;

/**
 * How many page requests are allowed in flight at once.
 *
 * Zotero has no published concurrent-request limit, but it does ask clients to
 * respect `Backoff` and `Retry-After` and to "not make more than a few
 * concurrent requests". Four keeps the fetch comfortably inside that while
 * still turning a 30-page read from thirty round trips into eight.
 */
const CONCURRENCY = 4;

export interface ZoteroPageRequest {
  /** Library root, e.g. `https://api.zotero.org/users/123`. */
  baseUrl: string;
  headers: Record<string, string>;
  /** Query parameters other than `limit` and `start`. */
  params?: Record<string, string | undefined>;
  fetchFn: typeof fetch;
  /** Used in error messages: "Zotero <label> fetch failed". */
  label?: string;
  /**
   * Path under the library root. Defaults to `/items`, which returns *every*
   * item including attachments, notes and annotations — use `/items/top` when
   * you mean bibliography entries. See {@link zoteroTopLevelPath}.
   */
  path?: string;
}

/**
 * The endpoint that returns bibliography entries and nothing else.
 *
 * `/items` includes child items, and a Zotero PDF attachment carries a title
 * like "Preprint PDF" — indistinguishable from a paper to anything that only
 * checks that a title exists.
 */
export function zoteroTopLevelPath(collection?: string): string {
  return typedCore().zoteroTopLevelPath(collection);
}

/**
 * A shared clock the whole read respects.
 *
 * With requests in flight concurrently, a `Backoff` on one of them is a
 * statement about the library, not about that request — honouring it on only
 * the response that carried it would let the other three keep hammering. This
 * holds a single "not before" instant that every request waits on.
 */
class BackoffGate {
  private until = 0;
  wait(): Promise<void> {
    const ms = this.until - Date.now();
    return ms > 0 ? delay(ms) : Promise.resolve();
  }
  note(res: Response): void {
    const ms = readyCore().zoteroServerBackoffMs(
      res.headers.get("Backoff") ?? undefined,
      res.headers.get("Retry-After") ?? undefined,
    );
    if (ms == null) return;
    const at = Date.now() + ms;
    if (at > this.until) this.until = at;
  }
  /** For a 429 with no usable header — back off by attempt, not by nothing. */
  noteAttempt(attempt: number): void {
    const at = Date.now() + readyCore().zoteroAttemptBackoffMs(attempt);
    if (at > this.until) this.until = at;
  }
}

function buildUrl(req: ZoteroPageRequest, start: number, limit: number): string {
  return readyCore().zoteroPageUrl(
    req.baseUrl,
    req.path ?? undefined,
    Object.entries(req.params ?? {}),
    start,
    limit,
  );
}

async function getPage(
  req: ZoteroPageRequest,
  gate: BackoffGate,
  start: number,
  limit = ZOTERO_PAGE,
): Promise<{ items: unknown[]; total: number | null }> {
  const url = buildUrl(req, start, limit);
  for (let attempt = 0; ; attempt++) {
    await gate.wait();
    const res = await req.fetchFn(url, { headers: req.headers });
    gate.note(res);
    if (res.status === 429 && attempt < 3) {
      gate.noteAttempt(attempt);
      continue;
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `Zotero ${req.label ?? "items"} fetch failed (${res.status}). ${detail}`.trim(),
      );
    }
    const items = (await res.json()) as unknown[];
    // `headers.get` yields null when absent, and `Number(null)` is 0 — which is
    // finite. Read naively, a response with no `Total-Results` would claim the
    // library holds zero items and the read would stop after page one, losing
    // everything past the first hundred. That is precisely the failure the
    // serial loop was written to avoid: items that look missing get re-pushed
    // on the next sync, as duplicates.
    const totalHeader = res.headers.get("Total-Results");
    return { items, total: readyCore().zoteroTotalResults(totalHeader ?? undefined) ?? null };
  }
}

/** Run `work` over `inputs`, at most `limit` at a time, preserving order. */
async function mapWithConcurrency<T, R>(
  inputs: readonly T[],
  limit: number,
  work: (input: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(inputs.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, inputs.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= inputs.length) return;
      results[index] = await work(inputs[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Every item matching a query, fetched in as few round trips as the API allows.
 *
 * The first page carries `Total-Results`, so the remaining page offsets are
 * known immediately and can be fetched together instead of one after another.
 * That is the whole difference: reading 3,000 annotations used to be thirty
 * sequential requests — thirty times the latency to Zotero, in series, with
 * nothing else happening — and is now the first request plus eight rounds of
 * four.
 *
 * When the header is missing or unparseable it falls back to the old
 * walk-until-a-short-page loop, which is correct but slow, rather than guessing.
 */
export async function fetchAllZoteroItems<T>(req: ZoteroPageRequest): Promise<T[]> {
  const gate = new BackoffGate();
  const first = await getPage(req, gate, 0);
  const total = first.total;

  if (total == null) {
    const all = [...first.items];
    if (first.items.length < ZOTERO_PAGE) return all as T[];
    for (let start = ZOTERO_PAGE; ; start += ZOTERO_PAGE) {
      const page = await getPage(req, gate, start);
      all.push(...page.items);
      if (page.items.length < ZOTERO_PAGE) break;
    }
    return all as T[];
  }

  if (total <= first.items.length || first.items.length === 0) return first.items as T[];

  // Honour the server's actual page size: if the endpoint caps a page below
  // `ZOTERO_PAGE` (e.g. Zotero 7 local API returning 25 items when `Total-Results`
  // is 50), stepping by `ZOTERO_PAGE` (100) would produce an empty offset list
  // and silently drop everything after the first page.
  const pageSize = Math.min(ZOTERO_PAGE, first.items.length);
  const starts = readyCore().zoteroPageStarts(total, pageSize);
  const rest = await mapWithConcurrency(starts, CONCURRENCY, async (start) =>
    (await getPage(req, gate, start, pageSize)).items,
  );

  return [...first.items, ...rest.flat()] as T[];
}

/**
 * Just the item keys for a query — `format=keys` returns a newline-separated
 * list rather than full item JSON, so scoping a sync to a collection costs one
 * small response instead of paginating every item in it.
 */
export async function fetchZoteroItemKeys(req: ZoteroPageRequest): Promise<Set<string>> {
  const url = readyCore().zoteroKeysUrl(
    req.baseUrl,
    req.path ?? undefined,
    Object.entries(req.params ?? {}),
  );
  const res = await req.fetchFn(url, { headers: req.headers });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Zotero keys fetch failed (${res.status}). ${detail}`.trim());
  }
  const body = await res.text();
  return new Set(
    body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

/**
 * Every collection key under `rootKey` (including `rootKey` itself), walked via
 * `parentCollection`. Zotero's `/collections/<key>/items/top` only returns items
 * placed directly in `<key>`, whereas Zotero Desktop shows subcollection items
 * too. Falls back to `[rootKey]` if `/collections` cannot be read.
 */
export async function fetchZoteroSubcollectionKeys(
  baseUrl: string,
  rootKey: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
): Promise<string[]> {
  try {
    const rows = await fetchAllZoteroItems<{
      key?: string;
      data?: { key?: string; parentCollection?: string | false | null };
    }>({
      baseUrl,
      path: "/collections",
      headers,
      fetchFn,
      label: "collections",
    });
    if (!Array.isArray(rows) || rows.length === 0) return [rootKey];
    const childrenByParent = new Map<string, string[]>();
    for (const row of rows) {
      const k = row.data?.key ?? row.key;
      const parent = row.data?.parentCollection;
      if (!k || typeof parent !== "string" || !parent) continue;
      const list = childrenByParent.get(parent) ?? [];
      list.push(k);
      childrenByParent.set(parent, list);
    }
    const seen = new Set<string>([rootKey]);
    const queue = [rootKey];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const child of childrenByParent.get(current) ?? []) {
        if (!seen.has(child)) {
          seen.add(child);
          queue.push(child);
        }
      }
    }
    return [...seen];
  } catch {
    return [rootKey];
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- zotero-sync ---
export interface ZoteroSyncDeps {
  credentials: ZoteroCredentialsProvider;
  listPapers: () => Promise<Paper[]>;
  addPaper: (input: NewPaperInput) => Promise<unknown>;
  /** Persist a paper (used to write back Zotero item keys after a push). */
  savePaper?: (paper: Paper) => Promise<void>;
  /** Delete a local paper (used when its Zotero item was deleted remotely). */
  deletePaper?: (id: string) => Promise<void>;
  /** After pull, sync Zotero item-level tags onto the local paper. */
  onItemTags?: (paper: Paper, remote: ZoteroItemData) => Promise<void>;
  fetchFn?: typeof fetch;
  baseUrl?: string;
}

export class ZoteroSync {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  constructor(private readonly deps: ZoteroSyncDeps) {
    this.fetchFn = deps.fetchFn ?? ((...a) => fetch(...a));
    this.baseUrl = deps.baseUrl ?? "https://api.zotero.org";
  }

  /** One read of the remote library, and of the local one to match it against. */
  private async snapshot() {
    const creds = await this.deps.credentials();
    if (!creds.apiKey || !creds.library) {
      throw new Error("Zotero is not configured. Add your API key and library in Settings.");
    }
    const headers = zoteroHeaders(creds.apiKey);
    const libraryUrl = zoteroLibraryUrl(creds.library, this.baseUrl);
    const col = creds.collection;

    // Read ALL remote items (paginated; scoped to the project's collection AND
    // its subcollections, matching Zotero Desktop's view).
    let remoteRaw: { data?: ZoteroItemData }[];
    if (col) {
      const colKeys = await fetchZoteroSubcollectionKeys(libraryUrl, col, headers, this.fetchFn);
      const batches = await mapWithConcurrency(colKeys, CONCURRENCY, (k) =>
        fetchAllZoteroItems<{ data?: ZoteroItemData }>({
          baseUrl: libraryUrl,
          path: zoteroTopLevelPath(k),
          headers,
          fetchFn: this.fetchFn,
          label: "list",
        }),
      );
      const seenKeys = new Set<string>();
      remoteRaw = [];
      for (const item of batches.flat()) {
        const k = item.data?.key;
        if (k) {
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
        }
        remoteRaw.push(item);
      }
    } else {
      remoteRaw = await fetchAllZoteroItems<{ data?: ZoteroItemData }>({
        baseUrl: libraryUrl,
        path: zoteroTopLevelPath(undefined),
        headers,
        fetchFn: this.fetchFn,
        label: "list",
      });
    }
    const remote = remoteRaw
      .map((r) => r.data)
      .filter((d): d is ZoteroItemData => !!d && !!d.title)
      // Belt and braces: the endpoint should not return these, but importing a
      // child item as a paper is bad enough to be worth refusing twice. A
      // `parentItem` is the same statement from the other side — an item that
      // hangs off a paper is not one, whatever its `itemType` says.
      .filter((d) => !isChildItem(d));
    // Every top-level key Zotero still holds, before the title filter: an item
    // filtered out of the pull is still in the library, so its local paper must
    // not be deleted (P1-13). Child items stay out, so a leftover attachment
    // row is still cleaned up.
    const presentKeys = remoteRaw
      .map((r) => r.data)
      .filter((d): d is ZoteroItemData => !!d && !isChildItem(d))
      .map((d) => d.key)
      .filter((k): k is string => !!k);

    const local = await this.deps.listPapers();
    return { remote, presentKeys, local, headers, libraryUrl, col };
  }

  /**
   * The remote items the plan names become papers.
   *
   * The tag pass used to re-read the *entire* paper list inside this loop,
   * once per pulled item, to find the row it had just created — so pulling
   * 200 papers meant 200 full reads of a table that was growing as it went.
   * One read afterwards finds all of them.
   */
  private async pullItems(remote: ZoteroItemData[], indices: readonly number[]): Promise<number> {
    const pulledItems: ZoteroItemData[] = [];
    let added = 0;
    for (const i of indices) {
      const d = remote[i]!;
      try {
        await this.deps.addPaper(paperInputWithoutNulls(readyCore().zoteroRemoteToInput(d)));
        added += 1;
        if (this.deps.onItemTags && d.key) pulledItems.push(d);
      } catch (err) {
        console.warn(`Could not import Zotero item "${d.title ?? d.key ?? "unknown"}":`, err);
      }
    }

    if (pulledItems.length > 0 && this.deps.onItemTags) {
      const byZoteroKey = new Map<string, Paper>();
      for (const p of await this.deps.listPapers()) {
        const zk = p.metadata?.["zoteroKey"] as string | undefined;
        if (zk) byZoteroKey.set(zk, p);
      }
      for (const d of pulledItems) {
        const created = d.key ? byZoteroKey.get(d.key) : undefined;
        if (created) {
          try {
            await this.deps.onItemTags(created, d);
          } catch (err) {
            console.warn(`Could not sync tags for "${created.title}":`, err);
          }
        }
      }
    }
    return added;
  }

  /**
   * Pull only: every remote item not yet in the library becomes a paper, and
   * nothing is sent back or removed. This is the whole of a read from the
   * Zotero on this computer, whose local API answers GETs and nothing else —
   * and the first third of a sync against the cloud one.
   */
  async pull(): Promise<number> {
    const { remote, presentKeys, local } = await this.snapshot();
    const plan = readyCore().zoteroSyncPlan(remote, local.map(syncLocal), presentKeys);
    return this.pullItems(remote, plan.pull);
  }

  async sync(): Promise<ZoteroSyncResult> {
    const { remote, presentKeys, local, headers, libraryUrl, col } = await this.snapshot();
    // One plan from this snapshot. Reconcile in a safe order: PULL first
    // (additive), then PUSH (additive), then DELETE (destructive) last.
    const plan = readyCore().zoteroSyncPlan(remote, local.map(syncLocal), presentKeys);
    const pulled = await this.pullItems(remote, plan.pull);

    // --- push: local papers that have never been in Zotero. ---
    //
    // A stored `zoteroKey` means this row came from — or was already pushed to
    // — Zotero, so it is never a push candidate again. Pushing on "key exists
    // but is missing from the remote snapshot" is what re-seeded junk: rows
    // pulled from PDF attachments before the top-level fix carry an attachment
    // key, attachments are (correctly) absent from `/items/top`, and so every
    // sync exported "SAGE PDF Full Text" back to Zotero as a fresh top-level
    // item — which the next pull then imported as a genuine paper, immune to
    // every child-item filter. A key that is gone from the remote snapshot is a
    // delete to propagate, handled below; it is never a reason to push.
    const toPush = plan.push.map((i) => local[i]!);
    // Zotero takes at most 50 objects per write, and numbers the results by
    // position within that write, so each batch maps back by its own offset.
    // Only the items Zotero accepted count as pushed.
    let pushed = 0;
    for (let start = 0; start < toPush.length; start += ZOTERO_WRITE_LIMIT) {
      const batch = toPush.slice(start, start + ZOTERO_WRITE_LIMIT);
      const items = batch.map((p) => ({
        ...readyCore().toZoteroItem(p),
        ...(col ? { collections: [col] } : {}),
      }));
      const res = await this.fetchFn(`${libraryUrl}/items`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json", "Zotero-Write-Token": crypto.randomUUID().replace(/-/g, "") },
        body: JSON.stringify(items),
      });
      if (!res.ok) {
        const d = await res.text().catch(() => "");
        throw new Error(`Zotero push failed (${res.status}). ${d}`.trim());
      }
      const result = (await res.json()) as {
        successful?: Record<string, { key?: string }>;
      };
      const ok = result.successful ?? {};
      pushed += Object.keys(ok).length;
      // Write back the new Zotero keys so future deletes propagate.
      if (this.deps.savePaper) {
        for (const [idx, created] of Object.entries(ok)) {
          const paper = batch[Number(idx)];
          if (!paper || !created?.key) continue;
          // One failed write must not stop the keys of the papers after it
          // from being stored (P2-189).
          try {
            await this.deps.savePaper({
              ...paper,
              metadata: { ...paper.metadata, zoteroKey: created.key },
            });
          } catch (err) {
            console.warn(`Could not store the Zotero key of "${paper.title}":`, err);
          }
        }
      }
    }

    // --- delete-propagation: only remove a local paper when its Zotero item is
    // truly gone — its stored key is absent AND no remote item still matches it
    // by content. Skip entirely if the remote list came back empty, so a partial
    // or failed read can never mass-delete the library. ---
    //
    // The plan only knows the filtered read: one collection, titled top-level
    // items. A paper whose item moved to another collection, or lost its
    // title, is missing from that read but still in Zotero (P1-13). So before
    // deleting, one `format=keys` read of the whole library confirms the key
    // is really gone; any key still there is kept and counted.
    let deletedLocal = 0;
    let deletesSkipped = 0;
    if (this.deps.deletePaper && plan.delete.length > 0) {
      // Top-level keys only: `/items` also lists attachments and notes, and a
      // leftover row made from an attachment must still be cleaned up.
      const inLibrary = await fetchZoteroItemKeys({
        baseUrl: libraryUrl,
        path: "/items/top",
        headers,
        fetchFn: this.fetchFn,
      });
      for (const i of plan.delete) {
        const key = local[i]!.metadata?.["zoteroKey"] as string | undefined;
        if (key && inLibrary.has(key)) {
          deletesSkipped += 1;
          continue;
        }
        await this.deps.deletePaper(local[i]!.id);
        deletedLocal += 1;
      }
    }

    return { pushed, pulled, deletedLocal, deletesSkipped };
  }
}

/** Zotero's limit on objects per write request. */
const ZOTERO_WRITE_LIMIT = 50;

/** The fields of a local paper the sync plan matches on (Rust `ZoteroSyncLocal`). */
function syncLocal(p: Paper) {
  return {
    doi: p.doi,
    arxivId: p.arxivId,
    title: p.title,
    zoteroKey: p.metadata?.["zoteroKey"] as string | undefined,
  };
}
