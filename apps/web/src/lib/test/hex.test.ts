/** One byte-to-hex and one SHA-256 helper for the whole app. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256Hex, toHex } from "../hex";

test("toHex pads every byte to two lower-case digits", () => {
  assert.equal(toHex(new Uint8Array([0, 1, 15, 16, 171, 255])), "00010f10abff");
  assert.equal(toHex(new Uint8Array()), "");
});

test("sha256Hex hashes bytes and UTF-8 text the same way", async () => {
  const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  assert.equal(await sha256Hex(""), empty);
  assert.equal(await sha256Hex(new Uint8Array()), empty);
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(await sha256Hex("é"), await sha256Hex(new TextEncoder().encode("é")));
});

test("sha256Hex hashes only the view, not the whole backing buffer", async () => {
  const backing = new Uint8Array([9, 97, 98, 99, 9]);
  assert.equal(await sha256Hex(backing.subarray(1, 4)), await sha256Hex("abc"));
});
