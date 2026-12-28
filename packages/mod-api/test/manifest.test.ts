import { test } from "node:test";
import assert from "node:assert/strict";
import { appVersionAtLeast, checkManifest } from "../src/manifest.js";

const good = {
  id: "word-count",
  name: "Word count",
  version: "1.0.0",
  minAppVersion: "0.9.14",
  author: "Ada",
  description: "Counts words.",
  permissions: ["files:read"],
  platforms: ["desktop", "web"],
  entry: "main.js",
};

test("a valid manifest passes and comes back typed", () => {
  const result = checkManifest(good, "word-count");
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.manifest.id, "word-count");
});

test("author and description are optional", () => {
  const { author: _a, description: _d, ...rest } = good;
  assert.equal(checkManifest(rest, "word-count").ok, true);
});

test("a non-object is rejected", () => {
  for (const raw of [null, "x", 3, []]) {
    const result = checkManifest(raw, "word-count");
    assert.equal(result.ok, false);
  }
});

test("the id must match the folder", () => {
  const result = checkManifest(good, "other");
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors.join("\n"), /folder/);
});

test("bad ids are rejected", () => {
  for (const id of ["", "Word", "a", "-lead", "has space", "x".repeat(65)]) {
    assert.equal(checkManifest({ ...good, id }, id).ok, false, id);
  }
});

test("versions must be x.y.z", () => {
  assert.equal(checkManifest({ ...good, version: "1.0" }, "word-count").ok, false);
  assert.equal(checkManifest({ ...good, minAppVersion: "latest" }, "word-count").ok, false);
});

test("unknown permissions and platforms are rejected", () => {
  assert.equal(checkManifest({ ...good, permissions: ["root"] }, "word-count").ok, false);
  assert.equal(checkManifest({ ...good, platforms: ["toaster"] }, "word-count").ok, false);
  assert.equal(checkManifest({ ...good, platforms: [] }, "word-count").ok, false);
});

test("network permissions name a host", () => {
  for (const host of ["api.example.org", "api.example.org:443", "localhost:8080", "127.0.0.1:65535", "a-1.b-2.org"]) {
    assert.equal(checkManifest({ ...good, permissions: [`network:${host}`] }, "word-count").ok, true, host);
  }
  for (const bad of [
    "",
    "a/b",
    ".",
    "..",
    "a..b",
    ".example.org",
    "example.org.",
    "-example.org",
    "example-.org",
    "-",
    "api.example.org:",
    "api.example.org:0",
    "api.example.org:65536",
    "api.example.org:080",
    "api.example.org:80:80",
  ]) {
    assert.equal(checkManifest({ ...good, permissions: [`network:${bad}`] }, "word-count").ok, false, bad);
  }
});

test("the entry stays inside the mod folder", () => {
  for (const entry of [
    "../main.js",
    "/main.js",
    "C:/main.js",
    "a\\..\\b.js",
    "main.ts",
    "",
    ".js",
    "dist/.js",
    "./main.js",
    "a/./main.js",
    "a\\.\\main.js",
  ]) {
    assert.equal(checkManifest({ ...good, entry }, "word-count").ok, false, entry);
  }
  assert.equal(checkManifest({ ...good, entry: "dist/main.js" }, "word-count").ok, true);
});

test("every problem is reported, not only the first", () => {
  const result = checkManifest({ ...good, name: "", version: "x", entry: "../x.js" }, "word-count");
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.errors.length, 3);
});

test("appVersionAtLeast compares numerically and handles pre-release suffixes", () => {
  assert.equal(appVersionAtLeast("0.9.14", "0.9.14"), true);
  assert.equal(appVersionAtLeast("0.9.14", "0.9.9"), false);
  assert.equal(appVersionAtLeast("0.9.9", "0.9.14"), true);
  assert.equal(appVersionAtLeast("1.0.0", "0.99.99"), false);
  assert.equal(appVersionAtLeast("0.9.14", "1.0.0"), true);
  assert.equal(appVersionAtLeast("0.9.14", "0.9.14-dev"), true);
  assert.equal(appVersionAtLeast("0.9.13", "0.9.14-dev"), true);
  assert.equal(appVersionAtLeast("0.9.14", "0.9.14-rc.1+build.7"), true);
  assert.equal(appVersionAtLeast("0.9.15", "0.9.14-dev"), false);
  assert.equal(appVersionAtLeast("0.9.14", "not-a-version"), false);
  for (const bad of ["1.0.0-", "1.0.0+", "1.0.0-bad space!", "1.0.0+bad space!", "1.0.0-+meta"]) {
    assert.equal(appVersionAtLeast("1.0.0", bad), false, bad);
    assert.equal(appVersionAtLeast(bad, "1.0.0"), false, bad);
  }
});
