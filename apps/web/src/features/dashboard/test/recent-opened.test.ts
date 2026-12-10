/** 0.9.12 Home "Continue": the last things opened, per project, newest first. */
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { listOpened, recordOpened } from "../application/recent-opened";

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
});

const at = (n: number) => () => new Date(Date.UTC(2026, 11, 9, 12, n));

test("newest first, one row per item, three shown", () => {
  recordOpened("p", { kind: "paper", href: "/reader?paper=a", title: "A" }, at(1));
  recordOpened("p", { kind: "note", href: "/notes?page=b", title: "B" }, at(2));
  recordOpened("p", { kind: "paper", href: "/reader?paper=a", title: "A v2" }, at(3));
  recordOpened("p", { kind: "experiment", href: "/experiments/c", title: "C" }, at(4));
  recordOpened("p", { kind: "note", href: "/notes?page=d", title: "D" }, at(5));
  const list = listOpened("p");
  assert.deepEqual(list.map((i) => i.title), ["D", "C", "A v2"]);
  assert.equal(list[0]!.at, at(5)().toISOString());
});

test("projects keep their own list", () => {
  recordOpened("p", { kind: "paper", href: "/reader?paper=a", title: "A" }, at(1));
  recordOpened("q", { kind: "paper", href: "/reader?paper=z", title: "Z" }, at(2));
  assert.deepEqual(listOpened("p").map((i) => i.title), ["A"]);
  assert.deepEqual(listOpened("q").map((i) => i.title), ["Z"]);
});

test("an untitled item or junk in storage is skipped, never a crash", () => {
  recordOpened("p", { kind: "paper", href: "/reader?paper=a", title: "  " }, at(1));
  assert.deepEqual(listOpened("p"), []);
  mem.set("wf:home:recent", "{not json");
  assert.deepEqual(listOpened("p"), []);
  mem.set("wf:home:recent", JSON.stringify({ p: [{ title: 3 }, null, { kind: "note", href: "/notes?page=x", title: "X", at: "t" }] }));
  assert.deepEqual(listOpened("p").map((i) => i.title), ["X"]);
});
