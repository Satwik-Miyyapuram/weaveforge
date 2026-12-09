/**
 * 0.9.12 files sharing: the owner's "Bring changes in" on a shared note. A clean
 * merge writes the file at once; a conflict opens the merge view first; the base
 * moves to the shared text that was read when the button was pressed.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { loadTestCore } from "@/lib/test/load-test-core";
import type { BringIn, NoteBringIn } from "../application/bring-in";
import { BringInBar } from "../ui/bring-in-bar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

before(async () => {
  await loadTestCore();
});

function text(n: ReactTestInstance): string {
  return n.children.map((c) => (typeof c === "string" ? c : text(c))).join("");
}

async function render(plan: BringIn | null | Error, shared = "shared now") {
  const applied: string[] = [];
  const stopped: number[] = [];
  const goneOn: string[] = [];
  const replaced: string[] = [];
  const restored: string[] = [];
  const bringIn: NoteBringIn = {
    plan: async () => {
      if (plan instanceof Error) throw plan;
      return plan;
    },
    apply: async (body, sharedText) => void applied.push(`${body}|${sharedText}`),
    stop: async () => {
      stopped.push(applied.length);
      return "file now";
    },
    versions: async () => [
      { id: "1700000002000-bring-in", at: new Date(1_700_000_002_000), reason: "bring-in" },
      { id: "1700000001000-shared", at: new Date(1_700_000_001_000), reason: "shared" },
    ],
    version: async () => null,
    keep: async () => {},
    restore: async (id, sharedText) => {
      restored.push(`${id}|${sharedText}`);
      if (id.endsWith("bring-in")) throw new Error("That version is no longer kept.");
      return "old text";
    },
  };
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(
      createElement(BringInBar, {
        bringIn,
        sharedText: () => shared,
        replaceShared: (body: string) => void replaced.push(body),
        onStopped: (body: string) => void goneOn.push(body),
      }),
    );
  });
  const button = (label: string, nth = 0) => root.root.findAll((n) => n.type === "button" && text(n) === label)[nth]!;
  const status = () => root.root.findAll((n) => n.props.role === "status").map(text).join(" ");
  const click = async (label: string, nth = 0) => {
    await act(async () => {
      await button(label, nth).props.onClick();
    });
  };
  return { root, applied, stopped, goneOn, replaced, restored, button, status, click };
}

test("a clean merge writes the file at once and says so", async () => {
  const r = await render({ kind: "clean", text: "merged" });
  await r.click("Bring changes in");
  assert.deepEqual(r.applied, ["merged|shared now"]);
  assert.match(r.status(), /Brought the shared changes into your file/);
});

test("a conflict writes nothing until the picks are made", async () => {
  const r = await render({
    kind: "conflict",
    blocks: [
      { kind: "same", lines: ["a"] },
      { kind: "conflict", mine: ["m"], theirs: ["t"] },
    ],
  });
  await r.click("Bring changes in");
  assert.deepEqual(r.applied, []);
  await r.click("Keep theirs");
  await r.click("Bring in");
  assert.deepEqual(r.applied, ["a\nt|shared now"]);
  assert.match(r.status(), /Brought the shared changes into your file/);
});

test("cancelling the merge view writes nothing", async () => {
  const r = await render({ kind: "conflict", blocks: [{ kind: "conflict", mine: ["m"], theirs: ["t"] }] });
  await r.click("Bring changes in");
  await r.click("Cancel");
  assert.deepEqual(r.applied, []);
  assert.equal(r.root.root.findAll((n) => n.props.className === "merge-view").length, 0);
});

test("a note no longer shared, or a failure, is said plainly", async () => {
  const gone = await render(null);
  await gone.click("Bring changes in");
  assert.match(gone.status(), /not shared any more/);
  const failed = await render(new Error("disk full"));
  await failed.click("Bring changes in");
  assert.match(failed.status(), /Could not finish: disk full/);
  assert.deepEqual(failed.applied, []);
});

test("stop sharing, keep my file: nothing is written, the copy is deleted", async () => {
  const r = await render({ kind: "clean", text: "merged" });
  await r.click("Stop sharing");
  assert.deepEqual(r.stopped, []);
  await r.click("Keep my file");
  assert.deepEqual(r.applied, []);
  assert.deepEqual(r.stopped, [0]);
  assert.deepEqual(r.goneOn, ["file now"]);
});

test("stop sharing, keep the shared copy: the file becomes the shared text first", async () => {
  const r = await render({ kind: "clean", text: "merged" });
  await r.click("Stop sharing");
  await r.click("Keep the shared copy");
  assert.deepEqual(r.applied, ["shared now|shared now"]);
  assert.deepEqual(r.stopped, [1]);
});

test("stop sharing with a merge goes through the merge view, then stops", async () => {
  const r = await render({ kind: "conflict", blocks: [{ kind: "conflict", mine: ["m"], theirs: ["t"] }] });
  await r.click("Stop sharing");
  await r.click("Merge, then stop");
  assert.deepEqual(r.stopped, []);
  await r.click("Keep both");
  await r.click("Bring in");
  assert.deepEqual(r.applied, ["m\nt|shared now"]);
  assert.deepEqual(r.stopped, [1]);
  assert.deepEqual(r.goneOn, ["file now"]);
});

test("cancelling a merge before stopping keeps the note shared", async () => {
  const r = await render({ kind: "conflict", blocks: [{ kind: "conflict", mine: ["m"], theirs: ["t"] }] });
  await r.click("Stop sharing");
  await r.click("Merge, then stop");
  await r.click("Cancel");
  assert.deepEqual(r.stopped, []);
  assert.deepEqual(r.applied, []);
});

test("backing out of stop sharing changes nothing", async () => {
  const r = await render({ kind: "clean", text: "merged" });
  await r.click("Stop sharing");
  await r.click("Keep sharing");
  assert.deepEqual(r.stopped, []);
  assert.deepEqual(r.goneOn, []);
  assert.ok(r.button("Bring changes in"));
});

test("History lists the kept versions, newest first, with why each was kept", async () => {
  const r = await render(null);
  await r.click("History");
  const rows = r.root.root.findAll((n) => n.props.className === "collab-version").map(text);
  assert.equal(rows.length, 2);
  assert.match(rows[0]!, /Before bringing in/);
  assert.match(rows[1]!, /When sharing started/);
});

test("putting a version back replaces the shared copy and says so", async () => {
  const r = await render(null);
  await r.click("History");
  await r.click("Put back", 1);
  assert.deepEqual(r.restored, ["1700000001000-shared|shared now"]);
  assert.deepEqual(r.replaced, ["old text"]);
  assert.match(r.status(), /Put back the version from/);
});

test("a version that cannot be put back changes nothing and says why", async () => {
  const r = await render(null);
  await r.click("History");
  await r.click("Put back", 0);
  assert.deepEqual(r.replaced, []);
  assert.match(r.status(), /Could not finish: That version is no longer kept/);
});

test("closing History goes back to the bar", async () => {
  const r = await render(null);
  await r.click("History");
  await r.click("Close");
  assert.ok(r.button("Bring changes in"));
});
