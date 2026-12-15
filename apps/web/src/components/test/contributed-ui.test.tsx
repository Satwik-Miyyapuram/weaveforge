/**
 * What features and mods register shows up in the app: ink bar buttons,
 * Home cards and side panel tabs. Nothing registered, nothing rendered.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { homeCardRegistry, sidePanelRegistry, toolbarButtonRegistry } from "@/lib/contributions";

import { ContributedHomeCards, ContributedSidePanels, ContributedToolbarButtons } from "../contributed-ui";

test("a registered ink button renders on the ink toolbar only", () => {
  const off = toolbarButtonRegistry.register({ id: "t.wc", toolbar: "ink", label: "Word count", icon: "W", run: () => {} });
  try {
    const html = renderToStaticMarkup(<ContributedToolbarButtons toolbar="ink" />);
    assert.match(html, /aria-label="Word count"/);
    assert.match(html, />W</);
    assert.equal(renderToStaticMarkup(<ContributedToolbarButtons toolbar="reader" />), "");
  } finally {
    off();
  }
});

test("Home shows a section of registered cards, nothing when none", () => {
  assert.equal(renderToStaticMarkup(<ContributedHomeCards />), "");
  const off = homeCardRegistry.register({ id: "h.hello", label: "Hello", render: () => <p>hi there</p> });
  try {
    const html = renderToStaticMarkup(<ContributedHomeCards />);
    assert.match(html, />Hello</);
    assert.match(html, /hi there/);
  } finally {
    off();
  }
});

test("side panels list a tab per registered panel and show the first", () => {
  assert.equal(renderToStaticMarkup(<ContributedSidePanels where="reader" />), "");
  const a = sidePanelRegistry.register({ id: "p.a", where: "reader", label: "Alpha", render: () => <p>alpha body</p> });
  const b = sidePanelRegistry.register({ id: "p.b", where: "reader", label: "Beta", render: () => <p>beta body</p> });
  try {
    const html = renderToStaticMarkup(<ContributedSidePanels where="reader" />);
    assert.match(html, /role="tab"[^>]*>Alpha</);
    assert.match(html, />Beta</);
    assert.match(html, /alpha body/);
    assert.doesNotMatch(html, /beta body/);
  } finally {
    a();
    b();
  }
});

test("registered themes list as buttons, the one in use pressed", async () => {
  const { themeRegistry } = await import("@/lib/contributions");
  const { ContributedThemes } = await import("../contributed-ui");
  assert.equal(renderToStaticMarkup(<ContributedThemes current={null} onChange={() => {}} />), "");
  const config = { name: "Sea", mode: "dark" as const, surfaces: "borderless" as const, reactiveMotion: false, motionScale: 1, vars: {} };
  const off = themeRegistry.register({ id: "sea", label: "Sea", config });
  try {
    const html = renderToStaticMarkup(<ContributedThemes current={config} onChange={() => {}} />);
    assert.match(html, /aria-pressed="true"[^>]*>Sea</);
  } finally {
    off();
  }
});
