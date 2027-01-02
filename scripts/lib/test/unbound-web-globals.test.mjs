import assert from "node:assert/strict";
import test from "node:test";
import { findUnboundWebGlobals } from "../unbound-web-globals.mjs";

test("flags unbound globalThis.fetch and window.fetch values", () => {
  const src = [
    "export function a(fn = globalThis.fetch) { return fn; }",
    "const f = opts?.fetchFn ?? globalThis.fetch;",
    "run(candidates[0], window.fetch, signal);",
    "const raf = self.requestAnimationFrame;",
  ].join("\n");
  assert.deepEqual(findUnboundWebGlobals(src), [
    { line: 1, match: "globalThis.fetch" },
    { line: 2, match: "globalThis.fetch" },
    { line: 3, match: "window.fetch" },
    { line: 4, match: "self.requestAnimationFrame" },
  ]);
});

test("allows direct calls, arrow wrappers, bind/call/apply, typeof, assignments, and comments", () => {
  const src = [
    "// window.fetch in a comment is ignored",
    "/* globalThis.fetch in a block comment */",
    "const s = 'globalThis.fetch in a string';",
    "type F = typeof globalThis.fetch;",
    "const f: typeof window.fetch = (...args) => fetch(...args);",
    "const bound = globalThis.fetch.bind(globalThis);",
    "await globalThis.fetch('/api');",
    "window.setTimeout(() => {}, 10);",
    "window.fetch = wrapped;",
  ].join("\n");
  assert.deepEqual(findUnboundWebGlobals(src), []);
});
