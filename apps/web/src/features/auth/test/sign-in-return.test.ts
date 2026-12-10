import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { rememberSignInReturn, takeSignInReturn } from "../ui/sign-in-return";

/**
 * Google and the emailed link come back to the site's home page, so a share
 * link opened signed out was lost after sign-in. The page is kept before the
 * browser leaves and opened once the session lands.
 */

function memory(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

test("a share link page comes back once after sign-in", () => {
  const s = memory();
  rememberSignInReturn(s, { pathname: "/link", search: "?t=abc" }, 1000);
  assert.equal(takeSignInReturn(s, 2000), "/link?t=abc");
  assert.equal(takeSignInReturn(s, 3000), null);
});

test("home is not kept: there is nowhere to go back to", () => {
  const s = memory();
  rememberSignInReturn(s, { pathname: "/", search: "" }, 1000);
  assert.equal(takeSignInReturn(s, 2000), null);
});

test("a stale page is dropped (an abandoned sign-in must not steer a later one)", () => {
  const s = memory();
  rememberSignInReturn(s, { pathname: "/shared", search: "?relay=k" }, 0);
  assert.equal(takeSignInReturn(s, 31 * 60 * 1000), null);
  assert.equal(s.length, 0);
});

test("only a same-site path is followed", () => {
  const s = memory();
  for (const bad of ["//evil.example/x", "https://evil.example", "not json", '{"path":5,"at":1}']) {
    s.setItem("wf.signInReturn", bad.startsWith("{") || bad === "not json" ? bad : JSON.stringify({ path: bad, at: 1000 }));
    assert.equal(takeSignInReturn(s, 2000), null, bad);
  }
});

test("blocked storage neither throws nor returns a page", () => {
  const blocked = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
    removeItem() {
      throw new Error("blocked");
    },
  } as unknown as Storage;
  assert.doesNotThrow(() => rememberSignInReturn(blocked, { pathname: "/link", search: "?t=1" }, 1));
  assert.equal(takeSignInReturn(blocked, 2), null);
});

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("the login screen keeps the page before Google or the emailed link leaves (web only)", () => {
  const login = src("../ui/login-screen.tsx");
  assert.match(login, /function keepPage\(\)/);
  assert.match(login, /if \(desktop\(\) === null\) rememberSignInReturn\(/);
  assert.match(login, /keepPage\(\);\s*return run\(\(\) => getLightContainer\(\)\.auth\.signInWithGoogle/);
  assert.match(login, /keepPage\(\);\s*await getLightContainer\(\)\.auth\.sendMagicLink/);
});

test("the shell opens the kept page once signed in on home", () => {
  const shell = src("../../../app/app-shell.tsx");
  assert.match(shell, /takeSignInReturn\(/);
  assert.match(shell, /router\.replace\(back\)/);
});
