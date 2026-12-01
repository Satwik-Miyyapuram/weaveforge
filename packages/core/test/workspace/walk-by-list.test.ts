/**
 * `walkByList` is the recursive file walk the desktop, browser and Electron
 * folder adapters each wrote on top of `list` (xhelp-05).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { walkByList, type WorkspaceStat } from "../../src/index.js";

const file = (path: string): WorkspaceStat => ({ path, size: 1, modifiedAt: "t", kind: "file" });
const dir = (path: string): WorkspaceStat => ({ path, size: 0, modifiedAt: "t", kind: "dir" });

function fsOf(tree: Record<string, WorkspaceStat[]>) {
  const listed: string[] = [];
  return {
    listed,
    async list(at: string) {
      listed.push(at);
      return tree[at] ?? [];
    },
  };
}

async function collect(it: AsyncIterable<WorkspaceStat>) {
  const out: string[] = [];
  for await (const s of it) out.push(s.path);
  return out;
}

test("yields files depth-first in list order, never directories", async () => {
  const fs = fsOf({
    "": [file("a.md"), dir("d"), file("z.md")],
    d: [dir("d/e"), file("d/b.md")],
    "d/e": [file("d/e/c.md")],
  });
  assert.deepEqual(await collect(walkByList(fs, "")), ["a.md", "d/e/c.md", "d/b.md", "z.md"]);
  assert.deepEqual(fs.listed, ["", "d", "d/e"]);
});

test("an empty root or empty sub-directories yield nothing", async () => {
  assert.deepEqual(await collect(walkByList(fsOf({}), "")), []);
  assert.deepEqual(await collect(walkByList(fsOf({ "": [dir("x")], x: [dir("x/y")] }), "")), []);
});

test("walks from a sub-directory", async () => {
  const fs = fsOf({ "": [file("top.md"), dir("d")], d: [file("d/in.md")] });
  assert.deepEqual(await collect(walkByList(fs, "d")), ["d/in.md"]);
  assert.deepEqual(fs.listed, ["d"]);
});

test("a failing list rejects the walk", async () => {
  const fs = { list: async () => { throw new Error("denied"); } };
  await assert.rejects(collect(walkByList(fs, "")), /denied/);
});

test("sibling directories are listed together, not one round trip each", async () => {
  let inFlight = 0;
  let most = 0;
  const tree: Record<string, WorkspaceStat[]> = {
    "": [dir("a"), dir("b"), file("top.md"), dir("c")],
    a: [file("a/1.md")],
    b: [dir("b/x"), file("b/2.md")],
    "b/x": [file("b/x/3.md")],
    c: [file("c/4.md")],
  };
  const fs = {
    async list(at: string) {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return tree[at] ?? [];
    },
  };
  assert.deepEqual(await collect(walkByList(fs, "")), ["a/1.md", "b/x/3.md", "b/2.md", "top.md", "c/4.md"]);
  assert.equal(most, 3);
});

test("a failing sub-directory list rejects the walk, with no stray rejection", async () => {
  const stray: unknown[] = [];
  const onStray = (e: unknown) => stray.push(e);
  process.on("unhandledRejection", onStray);
  try {
    const fs = {
      async list(at: string) {
        if (at === "b") throw new Error("denied b");
        return at === "" ? [dir("a"), dir("b")] : [file(`${at}/f.md`)];
      },
    };
    await assert.rejects(collect(walkByList(fs, "")), /denied b/);
    // Stopping early leaves the prefetched lists unread: they must not surface as unhandled.
    const early = { async list(at: string) { if (at === "") return [file("x.md"), dir("bad")]; throw new Error("late"); } };
    for await (const _ of walkByList(early, "")) break;
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(stray, []);
  } finally {
    process.off("unhandledRejection", onStray);
  }
});
