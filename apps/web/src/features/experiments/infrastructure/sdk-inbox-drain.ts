/**
 * Pulls SDK rows queued on the server while the desktop was off into the
 * workspace files (experiments.md "Desktop off"). Claims a page of rows, hands
 * them to the shell's `sdk_inbox_drain`, and acks only the ids the shell says
 * are on disk; the rest stay claimed for 90 seconds and come back next time.
 */

/** The server's claim size; a shorter page is the last one. */
const PAGE = 100;
/** Bounds one drain at 5,000 rows, so a huge backlog cannot pin the app open. */
const MAX_PAGES = 50;

export interface InboxDrainDeps {
  fetchFn: typeof fetch;
  headers: () => Promise<HeadersInit>;
  /** The relay URL of an `/api/...` path. */
  url: (path: string) => string;
  /** Labels this app's claim, so its ack deletes only rows it claimed. */
  device: string;
  /** Writes rows into the workspace; answers the ids now on disk. */
  drain: (rows: unknown[]) => Promise<{ acked: number[] }>;
}

/** Drains the inbox; answers how many rows were acked. Throws on a failed claim, write or ack. */
export async function drainSdkInbox(deps: InboxDrainDeps): Promise<number> {
  let after = 0;
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = `device=${encodeURIComponent(deps.device)}&after=${after}`;
    const claim = await deps.fetchFn(deps.url(`/api/sdk/inbox?${query}`), { headers: await deps.headers() });
    if (!claim.ok) throw new Error(`SDK inbox claim failed (${claim.status})`);
    const { items } = (await claim.json()) as { items: { id: number }[] };
    if (items.length === 0) break;
    const { acked } = await deps.drain(items);
    if (acked.length > 0) {
      const headers = new Headers(await deps.headers());
      headers.set("Content-Type", "application/json");
      const ack = await deps.fetchFn(deps.url("/api/sdk/inbox/ack"), {
        method: "POST",
        headers,
        body: JSON.stringify({ ids: acked, device: deps.device }),
      });
      if (!ack.ok) throw new Error(`SDK inbox ack failed (${ack.status})`);
      total += acked.length;
    }
    if (items.length < PAGE) break;
    after = Math.max(...items.map((row) => row.id));
  }
  return total;
}
