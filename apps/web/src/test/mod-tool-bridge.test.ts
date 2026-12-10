/**
 * A mod's tool calls run through the MCP tool layer under its own session:
 * the same checks and drafts the MCP plugin gets, nothing written twice.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createModToolBridge, type ModToolAi } from "../lib/mods/tool-bridge";

function fakeAi() {
  const starts: { sourceIds: readonly string[]; proposalCapabilities: readonly string[] }[] = [];
  const dispatched: { sessionId: string; tool?: string; canWrite: boolean }[] = [];
  const ai: ModToolAi = {
    listSourceOptions: async () => [{ sourceId: "s1" }, { sourceId: "s2" }] as never,
    startSession: async (input) => {
      starts.push(input);
      return { grant: { id: `session-${starts.length}` } } as never;
    },
  };
  const dispatch = async (_ai: unknown, sessionId: string, settings: { proposalKinds: readonly string[] }, command: { tool?: string }) => {
    dispatched.push({ sessionId, tool: command.tool, canWrite: settings.proposalKinds.length > 0 });
    return "result";
  };
  return { ai, starts, dispatched, dispatch };
}

test("a mod's first call opens a session over every source; later calls reuse it", async () => {
  const f = fakeAi();
  let now = 0;
  const bridge = createModToolBridge({ ai: f.ai, host: {} as never, workspaceName: "W", dispatch: f.dispatch as never, now: () => now });
  const call = bridge("mod-a", { canWrite: false });
  assert.equal(await call("search_workspace", { query: "x" }), "result");
  now += 60_000;
  await call("get_workspace_outline", {});
  assert.equal(f.starts.length, 1);
  assert.deepEqual(f.starts[0]!.sourceIds, ["s1", "s2"]);
  assert.deepEqual(f.starts[0]!.proposalCapabilities, []);
  assert.deepEqual(f.dispatched.map((d) => d.sessionId), ["session-1", "session-1"]);
});

test("a mod that may write gets every proposal kind; one that may not gets none", async () => {
  const f = fakeAi();
  const bridge = createModToolBridge({ ai: f.ai, host: {} as never, workspaceName: "W", dispatch: f.dispatch as never, now: () => 0 });
  await bridge("writer", { canWrite: true })("suggest_create_vault_note", {});
  await bridge("reader", { canWrite: false })("search_workspace", {});
  assert.deepEqual(f.dispatched.map((d) => d.canWrite), [true, false]);
  assert.ok(f.starts[0]!.proposalCapabilities.length > 0);
});

test("a session near its end is replaced before the next call", async () => {
  const f = fakeAi();
  let now = 0;
  const bridge = createModToolBridge({ ai: f.ai, host: {} as never, workspaceName: "W", dispatch: f.dispatch as never, now: () => now });
  const call = bridge("mod-a", { canWrite: false });
  await call("search_workspace", {});
  now += 56 * 60_000;
  await call("search_workspace", {});
  assert.deepEqual(f.dispatched.map((d) => d.sessionId), ["session-1", "session-2"]);
});
