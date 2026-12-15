/**
 * A restored tab mounts its document the first time it is shown, not on open.
 *
 * Every tab of the last session used to mount its editor hidden, so opening
 * the workspace with a dozen tabs built a dozen editors before the first paint.
 */
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";

import { readyCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";

before(loadTestCore);

test("only the shown tab of a restored pane mounts its document", async () => {
  const { PaneView } = await import("../ui/pane-view");
  const noop = () => {};
  let layout = readyCore().emptyLayout();
  for (const id of ["n1", "n2", "n3"]) layout = readyCore().openTab(layout, { kind: "note", id });
  const mounted: string[] = [];
  const html = renderToStaticMarkup(
    <PaneView
      focus={false}
      layout={layout}
      labelFor={() => "Note"}
      renderDocument={(tab) => {
        mounted.push(tab.id);
        return <i className="doc">{tab.id}</i>;
      }}
      onActivate={noop}
      onClose={noop}
      onFocus={noop}
      onSplit={noop}
      onDropTab={noop}
      onRatio={noop}
      onSetMode={noop}
      onTogglePreview={noop}
    />,
  );
  assert.deepEqual(mounted, ["n3"]);
  // The other tabs still hold their place, so showing one later mounts it there.
  assert.equal(html.match(/class="pane-document"/g)?.length, 3);
});

test("a tab hidden behind another reads as not shown, so its reader can let go", async () => {
  const { act, create } = await import("react-test-renderer");
  const { PaneView } = await import("../ui/pane-view");
  const { usePaneTabShown } = await import("@/lib/hooks/use-pane-focused");
  const noop = () => {};
  let layout = readyCore().emptyLayout();
  for (const id of ["n1", "n2"]) layout = readyCore().openTab(layout, { kind: "note", id });
  const shown = new Map<string, boolean>();
  function Doc({ id }: { id: string }) {
    shown.set(id, usePaneTabShown());
    return null;
  }
  const view = (l: typeof layout) => (
    <PaneView
      focus={false}
      layout={l}
      labelFor={() => "Note"}
      renderDocument={(tab) => <Doc id={tab.id} />}
      onActivate={noop}
      onClose={noop}
      onFocus={noop}
      onSplit={noop}
      onDropTab={noop}
      onRatio={noop}
      onSetMode={noop}
      onTogglePreview={noop}
    />
  );
  // The pane's toolbar listens on window; node has none.
  (globalThis as { window?: unknown }).window = {
    addEventListener: noop,
    removeEventListener: noop,
    localStorage: { getItem: () => null, setItem: noop },
  };
  try {
    let tree!: ReturnType<typeof create>;
    await act(async () => { tree = create(view(layout)); });
    assert.equal(shown.get("n2"), true);
    const paneId = (layout.root as { id: string }).id;
    await act(async () => tree.update(view(readyCore().activateTab(layout, paneId, 0))));
    assert.deepEqual([shown.get("n1"), shown.get("n2")], [true, false]);
    await act(async () => tree.unmount());
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});
