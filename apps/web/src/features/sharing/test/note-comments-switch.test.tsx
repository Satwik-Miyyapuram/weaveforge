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
test("a files-mode item (path id) says comments are not available, and never asks the server", async () => {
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
  assert.match(text, /Comments are not available yet on files/);
  await act(async () => { r.unmount(); });
});
