import assert from "node:assert/strict";
import test from "node:test";
import { WORKSHOP_HTTP_PATH, workshopHttpForward } from "../infrastructure/workshop-http-forward";
import type { WorkshopClientDeps } from "../infrastructure/workshop-session-client";

function makeDeps(status: number, answer: unknown) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const deps: WorkshopClientDeps = {
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(answer), { status });
    },
    authHeaders: async () => ({ Authorization: "Bearer t" }),
  };
  return { deps, calls };
}

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

test("a request goes to the http route with the session, project and a base64 body", async () => {
  const { deps, calls } = makeDeps(200, { status: 200, headers: { "content-type": "application/json" }, body: btoa('{"ok":1}') });
  const res = await workshopHttpForward(deps, "S", "P")({
    method: "POST",
    url: "/project/P/compile",
    headers: { "content-type": "application/json" },
    body: bytes('{"draft":false}'),
  });
  assert.equal(calls[0]?.url, WORKSHOP_HTTP_PATH);
  assert.deepEqual(calls[0]?.body, {
    sessionId: "S",
    projectId: "P",
    method: "POST",
    url: "/project/P/compile",
    headers: { "content-type": "application/json" },
    body: btoa('{"draft":false}'),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/json");
  assert.equal(text(res.body), '{"ok":1}');
});

test("a body-less request sends null", async () => {
  const { deps, calls } = makeDeps(200, { status: 204, headers: {}, body: "" });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "GET", url: "/user/settings", headers: {}, body: null });
  assert.equal(calls[0]?.body.body, null);
  assert.equal(res.status, 204);
  assert.equal(res.body.length, 0);
});

test("binary bytes survive both ways", async () => {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const b64 = Buffer.from(all).toString("base64");
  const { deps, calls } = makeDeps(200, { status: 200, headers: {}, body: b64 });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "PUT", url: "/project/P/x", headers: {}, body: all });
  assert.equal(calls[0]?.body.body, b64);
  assert.deepEqual(res.body, all);
});

test("when the route fails the IDE sees a 502 with the message", async () => {
  const { deps } = makeDeps(403, { error: "That address is not allowed." });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "GET", url: "/project/Q", headers: {}, body: null });
  assert.equal(res.status, 502);
  assert.equal(text(res.body), "That address is not allowed.");
});

test("an expired session reads as Overleaf's 401", async () => {
  const { deps } = makeDeps(401, { error: "expired", expired: true });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "GET", url: "/project/P", headers: {}, body: null });
  assert.equal(res.status, 401);
});

test("overleaf.com has no metadata routes: they are answered here, empty, without a request", async () => {
  const { deps, calls } = makeDeps(200, { status: 404, headers: {}, body: "" });
  const forward = workshopHttpForward(deps, "S", "P");
  const project = await forward({ method: "GET", url: "/project/P/metadata", headers: {}, body: null });
  const doc = await forward({ method: "POST", url: "/project/P/doc/D/metadata", headers: {}, body: bytes('{"broadcast":false}') });
  assert.equal(calls.length, 0);
  assert.equal(project.status, 200);
  assert.deepEqual(JSON.parse(text(project.body)), { projectMeta: {} });
  assert.equal(doc.status, 200);
  assert.deepEqual(JSON.parse(text(doc.body)), {});
});

test("other project routes ending in metadata-like names still go to Overleaf", async () => {
  const { deps, calls } = makeDeps(200, { status: 200, headers: {}, body: "" });
  const forward = workshopHttpForward(deps, "S", "P");
  await forward({ method: "GET", url: "/project/P/metadata/extra", headers: {}, body: null });
  await forward({ method: "GET", url: "/project/P/file/metadata", headers: {}, body: null });
  assert.equal(calls.length, 2);
});

test("a 403 on the changes/users list (no review rights) reads as no users, so the IDE logs no error", async () => {
  const { deps } = makeDeps(200, { status: 403, headers: { "content-type": "text/plain" }, body: btoa("Forbidden") });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "GET", url: "/project/P/changes/users", headers: {}, body: null });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(text(res.body)), []);
});

test("a 403 on the comment threads (no review rights) reads as no threads, so the IDE logs no error", async () => {
  const { deps } = makeDeps(200, { status: 403, headers: { "content-type": "text/plain" }, body: btoa("Forbidden") });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "GET", url: "/project/P/threads", headers: {}, body: null });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(text(res.body)), {});
});

test("a refused editing-session heartbeat (analytics only) reads as accepted, so the IDE logs no error", async () => {
  const { deps } = makeDeps(200, { status: 502, headers: {}, body: btoa('{"message":"Failed to get User ID."}') });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "PUT", url: "/editingSession/P", headers: {}, body: null });
  assert.equal(res.status, 204);
});

test("other 403s still reach the IDE as 403", async () => {
  const { deps } = makeDeps(200, { status: 403, headers: {}, body: btoa("Forbidden") });
  const res = await workshopHttpForward(deps, "S", "P")({ method: "GET", url: "/project/P/changes/users/extra", headers: {}, body: null });
  assert.equal(res.status, 403);
});
