/**
 * 0.9.12: in a files workspace a note, a paper or an experiment opens the real share dialog (the
 * grant goes over the relay), while items with no files-mode share yet keep the "not available
 * yet" notice. Notes and papers get relay view links; an experiment is a view-only snapshot.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import ReactDOM from "react-dom";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import type { ShareableType } from "@weaveforge/core";

import { setContainerForTests } from "@/bootstrap";
import { loadTestCore } from "@/lib/test/load-test-core";
import { ProfileProvider } from "@/features/org";
import { AuthContext } from "@/features/auth";
import { MemberPicker } from "../ui/member-picker";
import { ShareDialog } from "../ui/share-dialog";
import { ShareLinkPanel } from "../ui/share-link-panel";
import { SharingLaterBody } from "../ui/sharing-later-notice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The node runner has no DOM and the test renderer cannot portal.
(ReactDOM as unknown as { createPortal: (node: ReactNode) => ReactNode }).createPortal = (node) => node;
Object.assign(globalThis, {
  document: {
    body: { style: {} },
    documentElement: { clientWidth: 0 },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  },
  window: { innerWidth: 0 },
});

// Files-mode shares go over the relay; a build without one is tested on its own below.
before(async () => {
  process.env.NEXT_PUBLIC_RELAY_URL = "https://relay.test";
  await loadTestCore();
});
after(() => setContainerForTests(null));

/** Every path resolves to an empty list unless `over` names it. */
function stub(over: Record<string, unknown> = {}): unknown {
  return new Proxy(() => undefined, {
    get: (_t, key) => {
      if (key === "then") return undefined;
      const hit = over[key as string];
      if (typeof hit === "function" || typeof hit === "boolean") return hit;
      return stub((hit ?? {}) as Record<string, unknown>);
    },
    apply: () => Promise.resolve([]),
  });
}

async function open(filesMode: boolean, resourceType: ShareableType, resourceId: string | null) {
  let lists = 0;
  setContainerForTests(stub({
    workspace: { filesMode },
    sharing: {
      listDirectory: async () => [{ id: "b", fullName: "Person b" }],
      shareLinksEnabled: () => true,
      manageSharing: { listForResource: async () => { lists += 1; return []; } },
    },
  }) as never);
  const auth = { user: null, loading: false, expired: false, sessionEpoch: 0, signOut: async () => {}, updatePassword: async () => {} } as never;
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(createElement(AuthContext.Provider, { value: auth },
      createElement(ProfileProvider, null,
        createElement(ShareDialog, { resourceType, resourceId, projectId: "Thesis", title: "Share", onClose: () => {} }))));
  });
  return { r, lists: () => lists };
}

/** The access levels the dialog offers. */
function accessValues(r: ReactTestRenderer): string[] {
  const picker = r.root.find((n) => n.props.id === "share-permission" && n.props.children !== undefined);
  return ([] as { props: { value: string } }[]).concat(picker.props.children).map((o) => o.props.value);
}

test("files mode: a note opens the share dialog with the people picker and the link panel", async () => {
  const { r, lists } = await open(true, "vault_page", "Thesis/notes/Idea.md");
  assert.equal(r.root.findAllByType(MemberPicker).length, 1, "people can be picked");
  assert.equal(r.root.findAllByType(SharingLaterBody).length, 0, "no 'not available' notice");
  assert.equal(r.root.findAllByType(ShareLinkPanel).length, 1, "view links go over the relay");
  assert.ok(lists() > 0, "current shares are listed");
  await act(async () => { r.unmount(); });
});

test("files mode: a paper opens the share dialog", async () => {
  const { r } = await open(true, "paper", "Thesis/papers/vaswani-2017");
  assert.equal(r.root.findAllByType(MemberPicker).length, 1);
  assert.equal(r.root.findAllByType(ShareLinkPanel).length, 1);
  await act(async () => { r.unmount(); });
});

test("files mode: an experiment opens the dialog view-only, with no link panel", async () => {
  const { r, lists } = await open(true, "experiment", "Thesis/experiments/run-1");
  assert.equal(r.root.findAllByType(MemberPicker).length, 1);
  assert.equal(r.root.findAllByType(SharingLaterBody).length, 0);
  assert.equal(r.root.findAllByType(ShareLinkPanel).length, 0, "a snapshot has no link");
  assert.deepEqual(accessValues(r), ["view"], "a snapshot is view only");
  assert.ok(lists() > 0);
  await act(async () => { r.unmount(); });
});

test("files mode: a milestone and a blanket share keep the notice and load no shares", async () => {
  for (const [type, id] of [["milestone", "Thesis/plan/m1"], ["vault_page", null]] as const) {
    const { r, lists } = await open(true, type, id);
    assert.equal(r.root.findAllByType(SharingLaterBody).length, 1, `${type} ${id}: notice`);
    assert.equal(r.root.findAllByType(MemberPicker).length, 0);
    assert.equal(lists(), 0, "no share call for an item that cannot be shared");
    await act(async () => { r.unmount(); });
  }
});

test("files mode with no relay set: a note shows the notice and sends no share call", async () => {
  delete process.env.NEXT_PUBLIC_RELAY_URL;
  try {
    const { r, lists } = await open(true, "vault_page", "Thesis/notes/Idea.md");
    assert.equal(r.root.findAllByType(SharingLaterBody).length, 1, "notice, not a server error on a file path");
    assert.equal(r.root.findAllByType(MemberPicker).length, 0);
    assert.equal(lists(), 0);
    await act(async () => { r.unmount(); });
  } finally {
    process.env.NEXT_PUBLIC_RELAY_URL = "https://relay.test";
  }
});

test("control: outside files mode the dialog keeps its link panel", async () => {
  const { r } = await open(false, "vault_page", "n1");
  assert.equal(r.root.findAllByType(ShareLinkPanel).length, 1);
  assert.ok(accessValues(r).includes("comment"));
  await act(async () => { r.unmount(); });
});
