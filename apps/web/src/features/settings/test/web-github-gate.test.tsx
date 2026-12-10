/**
 * In a browser the files live in the user's GitHub repo, so the app stays
 * behind a gate until GitHub is connected and the repo is copied in. There is
 * no Skip, and a dropped token brings the gate back.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { createElement, type ReactNode } from "react";
import ReactDOM from "react-dom";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import "@/lib/test/react-harness";
import type { GithubDeviceDeps } from "@/features/workspace/infrastructure/github-device";
import {
  finishWebGithubConnect,
  forgetWebGithubToken,
  startWebGithubConnect,
  WEB_GITHUB_REPO_KEY,
  WEB_GITHUB_SESSION_KEY,
} from "@/features/workspace/application/web-github";
import { GithubConnect } from "../ui/github-connect";
import { GithubOnboarding } from "../ui/github-onboarding";
import { WebGithubGate, gateSkipsRoute } from "../ui/web-github-gate";

// The node runner has no DOM and the test renderer cannot portal, so the
// portal is rendered in place.
(ReactDOM as unknown as { createPortal: (node: ReactNode) => ReactNode }).createPortal = (node) => node;

const g = globalThis as { window?: unknown; document?: unknown };
const original = { window: g.window, document: g.document };
after(() => {
  g.window = original.window;
  g.document = original.document;
});

let store: Record<string, string>;
const mounted: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

beforeEach(() => {
  store = {};
  // A plain browser: no `window.weaveforge`.
  g.window = {
    innerWidth: 0,
    localStorage: {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => void (store[k] = v),
      removeItem: (k: string) => void delete store[k],
    },
    open: () => undefined,
  };
  g.document = {
    body: { style: {} },
    documentElement: { clientWidth: 0 },
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  forgetWebGithubToken();
});

/** Connect GitHub against a fake relay and API: token in memory, repo octo/weaveforge-thesis remembered. */
async function connect(): Promise<void> {
  const routes: Record<string, unknown> = {
    "POST /api/github/device/code": { device_code: "dc", user_code: "AB-12", verification_uri: "https://github.com/login/device", interval: 1 },
    "GET /user": { login: "octo" },
    "GET /user/repos?affiliation=owner&visibility=private&sort=pushed&per_page=100": [
      { name: "weaveforge-thesis", full_name: "octo/weaveforge-thesis", private: true, owner: { login: "octo" }, default_branch: "main", pushed_at: "2026-12-01" },
    ],
  };
  const d: GithubDeviceDeps = {
    fetch: (async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url.replace("https://api.github.com", "").replace("relay:", "")}`;
      return key in routes ? new Response(JSON.stringify(routes[key]), { status: 200 }) : new Response("{}", { status: 404 });
    }) as typeof fetch,
    relay: (p) => `relay:${p}`,
    readPoll: (() => ({ kind: "token", token: "gho_x" })) as GithubDeviceDeps["readPoll"],
    sleep: () => Promise.resolve(),
  };
  await startWebGithubConnect(d);
  await finishWebGithubConnect(d);
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
const settle = () => new Promise((r) => setTimeout(r, 5));
const hasButton = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll((n) => n.type === "button" && textOf(n).includes(label)).length > 0;

async function mount(el: Parameters<typeof create>[0]): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(el);
    await settle();
  });
  mounted.push(tree);
  return tree;
}

/** Sign in, then do what GithubConnect does once connected. */
async function signIn(tree: ReactTestRenderer) {
  await act(async () => {
    await connect();
    tree.root.findByType(GithubConnect).props.onConnected();
    await settle();
  });
}

test("a browser with no repo gets the gate: GitHub holds the files, no Skip, no close", async () => {
  const tree = await mount(createElement(WebGithubGate, { sync: async () => undefined }));
  const text = textOf(tree.root);
  assert.match(text, /your own private GitHub repository/);
  assert.ok(hasButton(tree, "Connect GitHub"));
  assert.ok(!hasButton(tree, "Skip"), "no Skip");
  assert.equal(tree.root.findAll((n) => n.props["aria-label"] === "Close").length, 0, "no close button");
});

test("in a browser GithubOnboarding is the gate, not the skippable card", async () => {
  const tree = await mount(createElement(GithubOnboarding));
  const dialog = tree.root.find((n) => n.props.role === "dialog");
  assert.match(String(dialog.props.className), /github-onboarding/);
  assert.ok(!hasButton(tree, "Skip"));
});

test("a remembered repo without a token (after reload) asks to sign in again, naming the repo", async () => {
  store[WEB_GITHUB_REPO_KEY] = JSON.stringify({ login: "octo", repo: "octo/weaveforge-x", url: "https://github.com/octo/weaveforge-x.git" });
  const tree = await mount(createElement(WebGithubGate, { sync: async () => undefined }));
  assert.match(textOf(tree.root), /Sign in to GitHub again to open your files in octo\/weaveforge-x/);
});

test("a remembered repo with a kept sign-in opens without asking; sync refreshes the token", async () => {
  store[WEB_GITHUB_REPO_KEY] = JSON.stringify({ login: "octo", repo: "octo/weaveforge-x", url: "https://github.com/octo/weaveforge-x.git" });
  store[WEB_GITHUB_SESSION_KEY] = JSON.stringify({ sealedRefresh: "sealed1" });
  const tree = await mount(createElement(WebGithubGate, { sync: async () => undefined }));
  assert.equal(tree.toJSON(), null);
});

test("signing in copies the repo, showing Copying, then the gate opens", async () => {
  let release: () => void = () => undefined;
  let syncs = 0;
  const sync = () => {
    syncs++;
    return new Promise<void>((r) => (release = r));
  };
  const tree = await mount(createElement(WebGithubGate, { sync }));
  await signIn(tree);
  assert.equal(syncs, 1);
  assert.match(textOf(tree.root), /Copying your files from GitHub/);
  await act(async () => {
    release();
    await settle();
  });
  assert.equal(tree.toJSON(), null);
});

test("a failed copy shows why, and Retry copies again", async () => {
  let fail = true;
  let syncs = 0;
  const sync = async () => {
    syncs++;
    if (fail) throw new Error("GitHub is down");
  };
  const tree = await mount(createElement(WebGithubGate, { sync }));
  await signIn(tree);
  assert.match(textOf(tree.root), /GitHub is down/);
  fail = false;
  await act(async () => {
    tree.root.find((n) => n.type === "button" && textOf(n).includes("Retry")).props.onClick();
    await settle();
  });
  assert.equal(syncs, 2);
  assert.equal(tree.toJSON(), null);
});

test("a dropped token brings the gate back", async () => {
  await connect();
  const tree = await mount(createElement(WebGithubGate, { sync: async () => undefined }));
  assert.equal(tree.toJSON(), null, "already connected: no gate");
  await act(async () => {
    forgetWebGithubToken();
    await settle();
  });
  assert.match(textOf(tree.root), /Sign in to GitHub again/);
});

test("while GitHub waits for the app install, the card links to the install page, then drops the link", async () => {
  const install = "https://github.com/apps/weaveforge-git/installations/new";
  const installed = { installations: [{ account: { login: "octo" }, repository_selection: "all" }] };
  const answers: unknown[] = [{ installations: [] }, installed];
  const routes: Record<string, unknown> = {
    "POST /api/github/device/code": { device_code: "dc", user_code: "AB-12", verification_uri: "https://github.com/login/device", interval: 1 },
    "POST /api/github/device/token": { sealed_refresh: "sealed1", install_url: install },
    "GET /user": { login: "octo" },
    "GET /user/repos?affiliation=owner&visibility=private&sort=pushed&per_page=100": [
      { name: "weaveforge-thesis", full_name: "octo/weaveforge-thesis", private: true, owner: { login: "octo" }, default_branch: "main", pushed_at: "2026-12-01" },
    ],
  };
  let wake: () => void = () => undefined;
  let sleeps = 0;
  const d: GithubDeviceDeps = {
    fetch: (async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url.replace("https://api.github.com", "").replace("relay:", "")}`;
      if (key === "GET /user/installations") return new Response(JSON.stringify(answers.shift() ?? installed), { status: 200 });
      return key in routes ? new Response(JSON.stringify(routes[key]), { status: 200 }) : new Response("{}", { status: 404 });
    }) as typeof fetch,
    relay: (p) => `relay:${p}`,
    readPoll: (() => ({ kind: "token", token: "ghu_x" })) as GithubDeviceDeps["readPoll"],
    // The token poll's sleep passes; the install wait's is held until woken.
    sleep: () => (sleeps++ === 0 ? Promise.resolve() : new Promise<void>((r) => (wake = r))),
    open: () => undefined,
  };
  const tree = await mount(createElement(GithubConnect));
  let finished!: Promise<unknown>;
  await act(async () => {
    await startWebGithubConnect(d);
    finished = finishWebGithubConnect(d);
    await settle();
  });
  const links = tree.root.findAll((n) => n.type === "a" && textOf(n).includes("Install the app"));
  assert.equal(links.length, 1, "a link the browser cannot block, beside the popup");
  assert.equal(links[0]!.props.href, install);
  assert.equal(links[0]!.props.target, "_blank");
  assert.match(String(links[0]!.props.rel), /noopener/);
  await act(async () => {
    wake();
    await finished;
    await settle();
  });
  assert.equal(tree.root.findAll((n) => n.type === "a" && textOf(n).includes("Install the app")).length, 0);
});

test("a shared link and the shared items open without GitHub: they live on the relay", () => {
  // Someone with no GitHub opening a share link saw the gate over the link page.
  assert.ok(gateSkipsRoute("/link"));
  assert.ok(gateSkipsRoute("/shared"));
  assert.ok(gateSkipsRoute("/shared/"));
  for (const own of ["/", "/notes", "/papers", "/settings", "/sharedx", "/linked", null]) {
    assert.ok(!gateSkipsRoute(own), String(own));
  }
  const onboarding = readFileSync(fileURLToPath(new URL("../ui/github-onboarding.tsx", import.meta.url)), "utf8");
  assert.match(onboarding, /gateSkipsRoute\(usePathname\(\)\)/);
});
