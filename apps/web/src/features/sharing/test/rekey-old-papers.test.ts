/**
 * 0.9.12: a paper shared before the `pap-` prefix lists as a note for its people.
 * The owner's app moves each such paper to a prefixed key on start, so nobody
 * waits for the owner to share it again.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rekeyOldPapers, rekeyOnSignIn } from "../infrastructure/rekey-old-papers";
import { RelaySignedOutError } from "../infrastructure/relay-share-client";
import { NoActiveProjectError } from "@/backend/providers/files/active-project-folder";

test("each old-keyed paper is re-keyed; one failure is logged and the rest still run", async () => {
  const done: string[] = [];
  const warned: string[] = [];
  await rekeyOldPapers(
    { oldKeyed: async () => ["p1", "p2", "p3"] },
    {
      rekeyPaper: async (id) => {
        if (id === "p2") throw new Error("relay 500");
        done.push(id);
      },
    },
    (e) => warned.push(String(e)),
  );
  assert.deepEqual(done, ["p1", "p3"]);
  assert.deepEqual(warned, ["Error: relay 500"]);
});

test("signed out, nothing is tried and nothing is logged: the next start tries again", async () => {
  const tried: string[] = [];
  const warned: unknown[] = [];
  await rekeyOldPapers(
    { oldKeyed: async () => ["p1", "p2"] },
    {
      rekeyPaper: async (id) => {
        tried.push(id);
        throw new RelaySignedOutError();
      },
    },
    (e) => warned.push(e),
  );
  assert.deepEqual(tried, ["p1"]);
  assert.deepEqual(warned, []);
});

test("an unreadable key map is logged, not thrown", async () => {
  const warned: string[] = [];
  await rekeyOldPapers({ oldKeyed: async () => Promise.reject(new Error("bad map")) }, { rekeyPaper: async () => {} }, (e) =>
    warned.push(String(e)),
  );
  assert.deepEqual(warned, ["Error: bad map"]);
});

/** A stand-in auth: `emit` plays a sign-in (a user) or a sign-out (null). */
function fakeAuth() {
  const listeners: ((user: { id: string } | null) => void)[] = [];
  return {
    onChange(cb: (user: { id: string } | null) => void) {
      listeners.push(cb);
      return () => listeners.splice(listeners.indexOf(cb), 1);
    },
    emit: (user: { id: string } | null) => listeners.forEach((cb) => cb(user)),
    count: () => listeners.length,
  };
}

test("the re-key runs on start and again on each sign-in, so a start while signed out is not the last try", async () => {
  const auth = fakeAuth();
  let runs = 0;
  rekeyOnSignIn(auth, async () => {
    runs += 1;
  });
  await Promise.resolve();
  assert.equal(runs, 1);
  auth.emit(null);
  await Promise.resolve();
  assert.equal(runs, 1, "a sign-out does not run it");
  auth.emit({ id: "u-1" });
  await Promise.resolve();
  assert.equal(runs, 2);
});

test("a sign-in while a re-key runs does not start a second one alongside it", async () => {
  const auth = fakeAuth();
  let runs = 0;
  let finish!: () => void;
  rekeyOnSignIn(auth, () => {
    runs += 1;
    return new Promise<void>((resolve) => (finish = resolve));
  });
  auth.emit({ id: "u-1" });
  assert.equal(runs, 1);
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  auth.emit({ id: "u-1" });
  assert.equal(runs, 2, "once the first is done, the next sign-in runs again");
});

test("a failed run does not stop later sign-ins from running", async () => {
  const auth = fakeAuth();
  let runs = 0;
  rekeyOnSignIn(auth, async () => {
    runs += 1;
    throw new Error("boom");
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  auth.emit({ id: "u-1" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runs, 2);
});

test("the returned stop removes the sign-in listener", () => {
  const auth = fakeAuth();
  const { stop } = rekeyOnSignIn(auth, async () => {});
  assert.equal(auth.count(), 1);
  stop();
  assert.equal(auth.count(), 0);
});

test("relay shares re-key on sign-in, not only once at build", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../../container/relay-shares.ts", import.meta.url), "utf8");
  assert.match(src, /rekeyOnSignIn\(postgrest\.auth,/);
});

test("no project open, nothing is tried and nothing is logged: the next project open tries again", async () => {
  const tried: string[] = [];
  const warned: unknown[] = [];
  await rekeyOldPapers(
    { oldKeyed: async () => ["p1", "p2"] },
    { rekeyPaper: async (id) => void tried.push(id) },
    (e) => warned.push(e),
    async () => Promise.reject(new NoActiveProjectError()),
  );
  assert.deepEqual(tried, []);
  assert.deepEqual(warned, []);
});

test("a paper of another project is left for when that project is open, never shared as an empty copy", async () => {
  const tried: string[] = [];
  const warned: unknown[] = [];
  await rekeyOldPapers(
    { oldKeyed: async () => ["here", "elsewhere"] },
    { rekeyPaper: async (id) => void tried.push(id) },
    (e) => warned.push(e),
    async (id) => id === "here",
  );
  assert.deepEqual(tried, ["here"]);
  assert.deepEqual(warned, []);
});

test("now() runs the re-key again, one at a time with the sign-in runs", async () => {
  const auth = fakeAuth();
  let runs = 0;
  let finish!: () => void;
  const { now } = rekeyOnSignIn(auth, () => {
    runs += 1;
    return new Promise<void>((resolve) => (finish = resolve));
  });
  now();
  assert.equal(runs, 1, "the start run is still going");
  finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  now();
  assert.equal(runs, 2);
});

test("each project open re-keys the old papers it holds", async () => {
  const { readFileSync } = await import("node:fs");
  const relay = readFileSync(new URL("../../../container/relay-shares.ts", import.meta.url), "utf8");
  assert.match(relay, /rekeyOldPaperShares: rekey\.now/);
  assert.match(relay, /papers\.getById\(id\)/);
  const app = readFileSync(new URL("../../../create-app-container.ts", import.meta.url), "utf8");
  assert.match(app, /backend\.rekeyOldPaperShares\?\.\(\)/);
});
