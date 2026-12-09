/**
 * 0.9.12: the owner sees comments on a note's shared copy while the editor has
 * the copy open. The editor publishes the copy's comments by `<kind>:<id>`; the
 * pane chrome shows a Comments toggle backed by them, and nothing otherwise.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import * as Y from "yjs";

import { setContainerForTests } from "@/bootstrap";
import { loadTestCore } from "@/lib/test/load-test-core";
import { ProfileProvider } from "@/features/org";
import { AuthContext } from "@/features/auth";
import { commentsFor, publishComments } from "@/features/collab/application/parts";
import { YjsCommentRepository } from "@/features/collab/infrastructure/yjs-comment-repository";
import { SharedCopyComments } from "../ui/shared-copy-comments";
import { CommentsToggle } from "../ui/comments-toggle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

before(async () => { await loadTestCore(); });
after(() => setContainerForTests(null));

const auth = { user: null, loading: false, expired: false, sessionEpoch: 0, signOut: async () => {}, updatePassword: async () => {} } as never;
const wrap = (child: ReturnType<typeof createElement>) =>
  createElement(AuthContext.Provider, { value: auth }, createElement(ProfileProvider, null, child));

/** Every container path is a server call that must not happen. */
function noServer(calls: string[]): unknown {
  const at = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => (key === "then" ? undefined : at(`${path}.${String(key)}`)),
      apply: () => {
        calls.push(path);
        return Promise.resolve([]);
      },
    });
  return at("container");
}

test("publishComments keeps one store per document and clears it", () => {
  const repo = new YjsCommentRepository(new Y.Doc(), { authorId: "me" });
  publishComments("note:a", repo);
  assert.equal(commentsFor("note:a"), repo);
  assert.equal(commentsFor("note:b"), null);
  publishComments("note:a", null);
  assert.equal(commentsFor("note:a"), null);
  publishComments("note:never", null);
  assert.equal(commentsFor("note:never"), null);
});

test("the owner's toggle shows only while the shared copy is open, and reads the copy", async () => {
  const calls: string[] = [];
  setContainerForTests(noServer(calls) as never);
  const doc = new Y.Doc();
  const peer = new YjsCommentRepository(doc, { authorId: "friend" });
  await peer.add({ resourceType: "note", resourceId: "n1", body: "From a friend" });

  // The open toggle listens for outside clicks on the document.
  const g = globalThis as { document?: unknown };
  const hadDocument = "document" in g;
  if (!hadDocument) g.document = { addEventListener() {}, removeEventListener() {} };
  after(() => { if (!hadDocument) delete g.document; });

  let r!: ReactTestRenderer;
  await act(async () => { r = create(wrap(createElement(SharedCopyComments, { kind: "note", id: "n1" }))); });
  assert.equal(r.root.findAllByType(CommentsToggle).length, 0, "nothing before the copy is open");

  await act(async () => { publishComments("note:n1", new YjsCommentRepository(doc, { authorId: "owner" })); });
  const toggle = r.root.findByType(CommentsToggle);
  assert.equal(toggle.props.isOwner, true);
  await act(async () => { r.root.findByProps({ "aria-expanded": false }).props.onClick(); });
  assert.match(JSON.stringify(r.toJSON()), /From a friend/);

  await act(async () => { publishComments("note:n1", null); });
  assert.equal(r.root.findAllByType(CommentsToggle).length, 0, "gone when the copy closes");
  assert.deepEqual(calls.filter((c) => c.includes("manageComments")), [], "the server is never asked");
  await act(async () => { r.unmount(); });
});

test("the editor publishes the copy's comments only on the shared branch, and clears them on teardown", () => {
  const editor = readFileSync(
    fileURLToPath(new URL("../../collab/ui/collaborative-markdown-editor.tsx", import.meta.url)),
    "utf8",
  );
  const seed = editor.slice(editor.indexOf("const seed = () => {"), editor.indexOf("const onError ="));
  const shared = seed.slice(0, seed.indexOf("reconcileWithBody"));
  assert.match(shared, /publishComments\(docKey, new YjsCommentRepository\(doc, \{ authorId \}\)\)/);
  assert.equal(seed.split("publishComments").length - 1, 1, "the file branch publishes none");
  assert.match(editor, /publishPeers\(docKey, \[\]\);\s*publishComments\(docKey, null\);/);
});
