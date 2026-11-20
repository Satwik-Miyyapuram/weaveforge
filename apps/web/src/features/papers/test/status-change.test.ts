/** A status change from the card, the table or the note: a failure must reach the user. */
import assert from "node:assert/strict";
import test from "node:test";
import { runStatusChange } from "../ui/status-change";

function deps(over: { fail?: string } = {}) {
  const log: string[] = [];
  let busy = false;
  return {
    log,
    busyNow: () => busy,
    deps: {
      setStatus: async (id: string, status: string) => {
        if (over.fail !== undefined) throw new Error(over.fail);
        return { id, status };
      },
      onReplace: (p: { id: string; status: string }) => log.push(`replace:${p.id}:${p.status}`),
      notify: (message: string) => log.push(`toast:${message}`),
      setBusy: (b: boolean) => {
        busy = b;
      },
    },
  };
}

test("a successful change hands back the saved paper and clears busy", async () => {
  const d = deps();
  const ok = await runStatusChange(d.deps, "p1", "read");
  assert.equal(ok, true);
  assert.deepEqual(d.log, ["replace:p1:read"]);
  assert.equal(d.busyNow(), false);
});

test("a failed change says why, keeps the old status and clears busy", async () => {
  const d = deps({ fail: "offline" });
  const ok = await runStatusChange(d.deps, "p1", "read");
  assert.equal(ok, false);
  assert.deepEqual(d.log, ["toast:Couldn't change status: offline"]);
  assert.equal(d.busyNow(), false);
});

test("a failure with no message still tells the user", async () => {
  const d = deps({ fail: "" });
  await runStatusChange(d.deps, "p1", "read");
  assert.deepEqual(d.log, ["toast:Couldn't change status"]);
});
