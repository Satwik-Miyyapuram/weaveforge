import assert from "node:assert/strict";
import { test } from "node:test";

import { LOCAL_USER_ID, type ICurrentUserProvider } from "@weaveforge/core";
import { BucketAssetStore } from "@/lib/parts-1";
import { localUserSession } from "../local-user-session";

const signedOut: ICurrentUserProvider = {
  getCurrentUserId: async () => null,
  requireUserId: () => Promise.reject(new Error("Not signed in.")),
};
const signedIn: ICurrentUserProvider = { getCurrentUserId: async () => "u-1", requireUserId: async () => "u-1" };

test("signed out, the local user stands in, so a folder write needs no account", async () => {
  const session = localUserSession(signedOut);
  assert.equal(await session.getCurrentUserId(), LOCAL_USER_ID);
  assert.equal(await session.requireUserId(), LOCAL_USER_ID);
});

test("signed in, the real user is kept", async () => {
  const session = localUserSession(signedIn);
  assert.equal(await session.getCurrentUserId(), "u-1");
  assert.equal(await session.requireUserId(), "u-1");
});

test("an asset upload with no account lands under the local user, not 'Not signed in.'", async () => {
  const uploads: string[] = [];
  const blobs = { upload: async (_bucket: string, path: string) => void uploads.push(path) } as never;
  const store = new BucketAssetStore("vault-assets", blobs, localUserSession(signedOut));
  const path = await store.upload("page-1", new Blob([new Uint8Array([1])], { type: "image/png" }), "png");
  assert.match(path, new RegExp(`^${LOCAL_USER_ID}/page-1/[0-9a-f-]+\\.png$`));
  assert.deepEqual(uploads, [path]);
});
