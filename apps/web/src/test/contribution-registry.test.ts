import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry } from "../lib/contribution-registry";

test("register adds an entry and its disposer removes it", () => {
  const reg = createRegistry<{ id: string }>();
  const dispose = reg.register({ id: "a" });
  assert.deepEqual(reg.list().map((e) => e.id), ["a"]);
  dispose();
  assert.deepEqual(reg.list(), []);
});

test("entries keep registration order", () => {
  const reg = createRegistry<{ id: string }>();
  reg.register({ id: "b" });
  reg.register({ id: "a" });
  assert.deepEqual(reg.list().map((e) => e.id), ["b", "a"]);
});

test("a second entry with the same id is refused", () => {
  const reg = createRegistry<{ id: string }>();
  reg.register({ id: "a" });
  assert.throws(() => reg.register({ id: "a" }), /already registered/);
});

test("a disposer run twice removes nothing else", () => {
  const reg = createRegistry<{ id: string }>();
  const first = reg.register({ id: "a" });
  first();
  reg.register({ id: "a" });
  first();
  assert.deepEqual(reg.list().map((e) => e.id), ["a"]);
});

test("list returns the same array until something changes", () => {
  const reg = createRegistry<{ id: string }>();
  reg.register({ id: "a" });
  const before = reg.list();
  assert.equal(reg.list(), before);
  reg.register({ id: "b" });
  assert.notEqual(reg.list(), before);
});

test("subscribers hear register and dispose, and stop after unsubscribing", () => {
  const reg = createRegistry<{ id: string }>();
  let calls = 0;
  const off = reg.subscribe(() => calls++);
  const dispose = reg.register({ id: "a" });
  dispose();
  assert.equal(calls, 2);
  off();
  reg.register({ id: "b" });
  assert.equal(calls, 2);
});
