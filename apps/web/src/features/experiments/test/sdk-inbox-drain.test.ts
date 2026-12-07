import { test } from "node:test";
import assert from "node:assert/strict";

import { drainSdkInbox, type InboxDrainDeps } from "../infrastructure/sdk-inbox-drain";

/**
 * The SDK inbox drain (experiments.md "Desktop off"): claim queued rows, write
 * them through the shell, ack only what the shell says is on disk.
 */

type Call = { url: string; method: string; body: unknown };

function server(pages: { id: number }[][]) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url: input, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (method === "GET") {
      const after = Number(new URL(input, "http://x").searchParams.get("after"));
      const page = pages.find((rows) => (rows[0]?.id ?? 0) > after) ?? [];
      return new Response(JSON.stringify({ items: page }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  return { calls, fetchFn };
}

function deps(fetchFn: typeof fetch, drain: InboxDrainDeps["drain"]): InboxDrainDeps {
  return {
    fetchFn,
    headers: async () => ({ Authorization: "Bearer t" }),
    url: (path) => `https://relay${path}`,
    device: "dev-1",
    drain,
  };
}

test("acks only the rows the shell stored", async () => {
  const { calls, fetchFn } = server([[{ id: 1 }, { id: 2 }, { id: 3 }]]);
  const acked = await drainSdkInbox(deps(fetchFn, async () => ({ acked: [1, 3] })));
  assert.equal(acked, 2);
  const ack = calls.find((c) => c.method === "POST");
  assert.deepEqual(ack?.body, { ids: [1, 3], device: "dev-1" });
  assert.match(calls[0]?.url ?? "", /^https:\/\/relay\/api\/sdk\/inbox\?device=dev-1&after=0$/);
});

test("pages past a full claim by the last row id", async () => {
  const full = Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }));
  const { calls, fetchFn } = server([full, [{ id: 101 }]]);
  const acked = await drainSdkInbox(deps(fetchFn, async (rows) => ({ acked: rows.map((r) => (r as { id: number }).id) })));
  assert.equal(acked, 101);
  const gets = calls.filter((c) => c.method === "GET").map((c) => c.url);
  assert.deepEqual(gets.map((u) => new URL(u).searchParams.get("after")), ["0", "100"]);
});

test("an empty inbox sends no drain and no ack", async () => {
  const { calls, fetchFn } = server([]);
  let drained = false;
  const acked = await drainSdkInbox(
    deps(fetchFn, async () => {
      drained = true;
      return { acked: [] };
    }),
  );
  assert.equal(acked, 0);
  assert.equal(drained, false);
  assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("nothing stored sends no ack", async () => {
  const { calls, fetchFn } = server([[{ id: 7 }]]);
  await drainSdkInbox(deps(fetchFn, async () => ({ acked: [] })));
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
});

test("a failed claim throws and writes nothing", async () => {
  const fetchFn = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  let drained = false;
  await assert.rejects(
    drainSdkInbox(
      deps(fetchFn, async () => {
        drained = true;
        return { acked: [] };
      }),
    ),
  );
  assert.equal(drained, false);
});

test("a failed write leaves the rows unacked", async () => {
  const { calls, fetchFn } = server([[{ id: 1 }]]);
  await assert.rejects(
    drainSdkInbox(
      deps(fetchFn, async () => {
        throw new Error("disk full");
      }),
    ),
  );
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
});
