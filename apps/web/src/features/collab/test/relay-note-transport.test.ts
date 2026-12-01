/**
 * 0.9.8 sharing: a note opens over the relay only while it is shared, and the
 * body seeds the document exactly once: after the relay's state is in, or at
 * once when the note is not shared or the relay is gone before it synced.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { connectRelayNote, type RelayHooks } from "../infrastructure/relay-note-transport";

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(key: string | null | Error) {
  const log: string[] = [];
  let hooks: RelayHooks | null = null;
  const transport = connectRelayNote({
    shareKey: () => (key instanceof Error ? Promise.reject(key) : Promise.resolve(key)),
    open: (k, h) => {
      log.push(`open ${k}`);
      hooks = h;
      return { destroy: () => log.push("destroy") };
    },
    seed: () => log.push("seed"),
    onError: (stage, detail) => log.push(`error ${stage} ${detail}`),
    onConnected: () => log.push("connected"),
    onRejoin: (epoch) => log.push(`rejoin ${epoch}`),
  });
  return { log, transport, hooks: () => hooks! };
}

test("an unshared note seeds at once and opens nothing", async () => {
  const { log, transport } = setup(null);
  await tick();
  assert.deepEqual(log, ["seed"]);
  assert.equal(transport.live(), false);
});

test("a shared note seeds once, after the relay has synced", async () => {
  const { log, transport, hooks } = setup("k1");
  await tick();
  assert.deepEqual(log, ["open k1"]);
  assert.equal(transport.live(), true);
  hooks().onSynced();
  hooks().onSynced();
  assert.deepEqual(log, ["open k1", "connected", "seed"]);
  transport.destroy();
  assert.equal(log.at(-1), "destroy");
});

test("offline before the first sync drops the relay and seeds from the body", async () => {
  const { log, transport, hooks } = setup("k1");
  await tick();
  hooks().onEvent({ type: "offline" });
  assert.deepEqual(log, ["open k1", "destroy", "error relay offline", "seed"]);
  assert.equal(transport.live(), false);
});

test("offline after the sync keeps the relay, which rejoins on its own", async () => {
  const { log, transport, hooks } = setup("k1");
  await tick();
  hooks().onSynced();
  hooks().onEvent({ type: "offline" });
  hooks().onEvent({ type: "hello", epoch: 1, permission: "edit", readOnly: false });
  assert.deepEqual(log, ["open k1", "connected", "seed", "error relay offline", "connected"]);
  assert.equal(transport.live(), true);
});

test("a denial before the sync falls back to the body too", async () => {
  const { log, hooks } = setup("k1");
  await tick();
  hooks().onEvent({ type: "denied", reason: "revoked" });
  assert.deepEqual(log, ["open k1", "destroy", "error relay revoked", "seed"]);
});

// A denial is final (the provider stops): the note is no longer live.
test("a denial after the sync drops the relay and keeps the note local", async () => {
  const { log, transport, hooks } = setup("k1");
  await tick();
  hooks().onSynced();
  hooks().onEvent({ type: "denied", reason: "revoked" });
  assert.deepEqual(log, ["open k1", "connected", "seed", "destroy", "error relay revoked"]);
  assert.equal(transport.live(), false);
});

// A restore, or a room retired during a save, sends rejoin and the provider stops:
// the editor must start a fresh doc at the new epoch, or the note stays dead.
test("rejoin drops the relay and hands the epoch to the editor", async () => {
  const { log, transport, hooks } = setup("k1");
  await tick();
  hooks().onSynced();
  hooks().onEvent({ type: "rejoin", epoch: 4 });
  hooks().onEvent({ type: "offline" });
  assert.deepEqual(log, ["open k1", "connected", "seed", "destroy", "rejoin 4"]);
  assert.equal(transport.live(), false);
});

test("a failed key read seeds locally; destroy before the key opens nothing", async () => {
  const failed = setup(new Error("disk"));
  await tick();
  assert.deepEqual(failed.log, ["error relay Error: disk", "seed"]);

  const early = setup("k1");
  early.transport.destroy();
  await tick();
  assert.deepEqual(early.log, []);
});
