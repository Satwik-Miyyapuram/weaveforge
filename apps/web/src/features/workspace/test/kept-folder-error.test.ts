import assert from "node:assert/strict";
import { test } from "node:test";

import { isKeptFolderError } from "../application/kept-folder-error";

test("F97-P3: a folder that is not empty is kept silently, including Windows os error 145", () => {
  assert.equal(isKeptFolderError({ code: "ENOTEMPTY" }), true);
  assert.equal(isKeptFolderError(new Error("ENOTEMPTY: directory not empty")), true);
  assert.equal(isKeptFolderError(new Error("The directory is not empty. (os error 145)")), true);
  assert.equal(isKeptFolderError(new Error("os error 145")), true);
});

test("F97-P3: a folder already gone is kept silently", () => {
  assert.equal(isKeptFolderError({ code: "ENOENT" }), true);
  assert.equal(isKeptFolderError(new Error("NotFound: missing")), true);
});

test("F97-P3: any other failure is not kept, so it is logged", () => {
  assert.equal(isKeptFolderError(new Error("EPERM: operation not permitted")), false);
  assert.equal(isKeptFolderError(new Error("os error 5")), false);
  assert.equal(isKeptFolderError(new Error("os error 1450")), false);
});
