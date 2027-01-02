import assert from "node:assert/strict";
import { describe, it } from "node:test";

describe("Node test preload WebIDL fetch receiver guard", () => {
  it("throws Illegal invocation when detached globalThis.fetch is called on another object", () => {
    const holder = { fetchFn: globalThis.fetch };
    assert.throws(
      () => holder.fetchFn("https://example.invalid/"),
      /Illegal invocation/,
    );
  });

  it("allows an arrow-wrapped fetch on any receiver", () => {
    const holder = {
      fetchFn: ((...args: Parameters<typeof fetch>) => fetch(...args)) as typeof fetch,
    };
    const orig = globalThis.fetch;
    globalThis.fetch = (async () => new Response("ok", { status: 200 })) as typeof fetch;
    try {
      return holder.fetchFn("https://example.invalid/").then((res) => {
        assert.equal(res.status, 200);
      });
    } finally {
      globalThis.fetch = orig;
    }
  });
});
