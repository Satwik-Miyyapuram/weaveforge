/**
 * Moving from one note to another clears the comment composer (P2-245). The
 * draft, the quoted anchor and the reply box stayed put across a change of
 * resource, so a comment typed on note A could be posted on note B.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { setContainerForTests } from "@/bootstrap";
import { loadTestCore } from "@/lib/test/load-test-core";
import { ProfileProvider } from "@/features/org";
import { AuthContext } from "@/features/auth";
import { NoteComments } from "../ui/note-comments";
import * as Y from "yjs";
import { YjsCommentRepository } from "@/features/collab/infrastructure/yjs-comment-repository";
import { publishComments } from "@/features/collab/application/parts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

before(async () => { await loadTestCore(); });
after(() => setContainerForTests(null));

/** Every path resolves to an empty list unless `over` names it. */
function stub(over: Record<string, unknown> = {}): unknown {
  return new Proxy(() => undefined, {
    get: (_t, key) => {
      if (key === "then") return undefined;
      const hit = over[key as string];
      if (typeof hit === "function") return hit;
      return stub((hit ?? {}) as Record<string, unknown>);
    },
    apply: () => Promise.resolve([]),
  });
}

const NOTE_A = "3f2b9c1e-0000-4000-8000-00000000000a";
const NOTE_B = "3f2b9c1e-0000-4000-8000-00000000000b";

test("a draft typed on one note is gone when another note is shown (P2-245)", async () => {
  const added: unknown[] = [];
  setContainerForTests(stub({
    sharing: { manageComments: { list: async () => [], add: async (...args: unknown[]) => { added.push(args); } } },
  }) as never);
  const auth = { user: null, loading: false, expired: false, sessionEpoch: 0, signOut: async () => {}, updatePassword: async () => {} } as never;
  const view = (resourceId: string) =>
    createElement(AuthContext.Provider, { value: auth },
      createElement(ProfileProvider, null,
        createElement(NoteComments, { resourceType: "vault_page", resourceId, canComment: true, embedded: true })));
  let r!: ReactTestRenderer;
  await act(async () => { r = create(view(NOTE_A)); });
  await act(async () => {
    r.root.findByType("textarea").props.onChange({ target: { value: "About note A" } });
  });
  assert.equal(r.root.findByType("textarea").props.value, "About note A");
  await act(async () => { r.update(view(NOTE_B)); });
  assert.equal(r.root.findByType("textarea").props.value, "");
  assert.deepEqual(added, []);
  await act(async () => { r.unmount(); });
});
test("a files-mode item (path id) with no shared copy open says comments come with sharing, and never asks the server", async () => {
  const calls: string[] = [];
  setContainerForTests(stub({
    sharing: { manageComments: {
      list: async () => { calls.push("list"); return []; },
      add: async () => { calls.push("add"); },
    } },
  }) as never);
  const auth = { user: null, loading: false, expired: false, sessionEpoch: 0, signOut: async () => {}, updatePassword: async () => {} } as never;
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(createElement(AuthContext.Provider, { value: auth },
      createElement(ProfileProvider, null,
        createElement(NoteComments, {
          resourceType: "experiment", resourceId: "P/experiments/Run.experiment.md", canComment: true, embedded: true,
        }))));
  });
  assert.deepEqual(calls, []);
  assert.equal(r.root.findAllByType("textarea").length, 0);
  const text = JSON.stringify(r.toJSON());
  assert.match(text, /Share it to comment/);
  assert.doesNotMatch(text, /not available yet/);
  await act(async () => { r.unmount(); });
});

test("an owner's file note uses its open shared copy's threads (0.9.12)", async () => {
  const calls: string[] = [];
  setContainerForTests(stub({
    sharing: { manageComments: { list: async () => { calls.push("server"); return []; } } },
  }) as never);
  const PATH = "P/notes/Plan.note.md";
  const doc = new Y.Doc();
  const peer = new YjsCommentRepository(doc, { authorId: "user-p" });
  await peer.add({ resourceType: "vault_page", resourceId: PATH, body: "On the shared copy" });
  publishComments(`vault_page:${PATH}`, new YjsCommentRepository(doc, { authorId: "user-c" }));
  const auth = { user: null, loading: false, expired: false, sessionEpoch: 0, signOut: async () => {}, updatePassword: async () => {} } as never;
  let r!: ReactTestRenderer;
  try {
    await act(async () => {
      r = create(createElement(AuthContext.Provider, { value: auth },
        createElement(ProfileProvider, null,
          createElement(NoteComments, { resourceType: "vault_page", resourceId: PATH, canComment: true, isOwner: true, embedded: true }))));
    });
    const text = JSON.stringify(r.toJSON());
    assert.match(text, /On the shared copy/);
    assert.doesNotMatch(text, /Share it to comment/);
    assert.equal(r.root.findAllByType("textarea").length, 1);
    assert.deepEqual(calls, []);
    // The copy closes: back to the hint, no server call.
    await act(async () => { publishComments(`vault_page:${PATH}`, null); });
    assert.match(JSON.stringify(r.toJSON()), /Share it to comment/);
    assert.deepEqual(calls, []);
  } finally {
    publishComments(`vault_page:${PATH}`, null);
    await act(async () => { r?.unmount(); });
  }
});

test("a comment store (a shared note's relay doc) is used instead of the server, and a peer's comment shows", async () => {
  const calls: string[] = [];
  setContainerForTests(stub({
    sharing: { manageComments: { list: async () => { calls.push("server"); return []; } } },
  }) as never);
  const doc = new Y.Doc();
  const repo = new YjsCommentRepository(doc, { authorId: "user-c" });
  const peer = new YjsCommentRepository(doc, { authorId: "user-p" });
  const store = { comments: repo, subscribe: (l: () => void) => repo.subscribe(l) };
  const auth = { user: null, loading: false, expired: false, sessionEpoch: 0, signOut: async () => {}, updatePassword: async () => {} } as never;
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(createElement(AuthContext.Provider, { value: auth },
      createElement(ProfileProvider, null,
        createElement(NoteComments, {
          resourceType: "relay_note", resourceId: "share-key", canComment: true, embedded: true, store,
        }))));
  });
  assert.doesNotMatch(JSON.stringify(r.toJSON()), /not available/);
  await act(async () => {
    r.root.findByType("textarea").props.onChange({ target: { value: "Mine" } });
  });
  const post = r.root.findAll((n) => n.type === "button" && JSON.stringify(n.props.children ?? "").includes("Comment"));
  await act(async () => { post[post.length - 1]!.props.onClick(); });
  await act(async () => { await peer.add({ resourceType: "relay_note", resourceId: "share-key", body: "From a peer" }); });
  const text = JSON.stringify(r.toJSON());
  assert.match(text, /Mine/);
  assert.match(text, /From a peer/);
  assert.deepEqual(calls, []);
  await act(async () => { r.unmount(); });
});
