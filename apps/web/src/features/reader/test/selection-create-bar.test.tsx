/** The create bar: Highlight, Underline, Comment | Close; Comment turns into the comment box. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

import { CloseButton } from "@/components/button";
import { SelectionCreateBar } from "../ui/selection-create-bar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("the bar offers icons in the mock's order, with a rule before Close", () => {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(SelectionCreateBar, { at: { x: 0, top: 0, bottom: 0, below: false }, onCreate: () => {}, onCancel: () => {} }));
  });
  const kids = tree.root.find((n) => n.props.role === "toolbar").children.map((c) =>
    typeof c === "string" ? c : c.type === CloseButton ? "Close" : ((c.props.label as string | undefined) ?? c.props.className),
  );
  assert.deepEqual(kids, ["Highlight", "Underline", "Comment", "pdf-reader-create-vr", "Close"]);
  act(() => tree.unmount());
});

test("Comment opens the input and Save makes a highlight carrying it", () => {
  const made: unknown[] = [];
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      createElement(SelectionCreateBar, {
        at: { x: 0, top: 0, bottom: 0, below: false },
        highlightColour: "#ff6666",
        underlineColour: "#2ea8e5",
        onCreate: (...args: unknown[]) => made.push(args),
        onCancel: () => {},
      }),
    );
  });
  act(() => tree.root.find((n) => n.type === "button" && n.props["aria-label"] === "Comment").props.onClick());
  const input = tree.root.find((n) => n.type === "textarea");
  assert.equal(input.props.placeholder, "Comment on this…");
  act(() => input.props.onChange({ target: { value: " a note " } }));
  act(() => input.props.onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {}, stopPropagation: () => {} }));
  assert.deepEqual(made, [["highlight", "#ff6666", "a note"]]);
  act(() => tree.unmount());
});

test("Enter while a save is in flight saves nothing more (24-20)", () => {
  const made: unknown[] = [];
  let busy = false;
  let tree!: ReactTestRenderer;
  const render = () =>
    createElement(SelectionCreateBar, {
      at: { x: 0, top: 0, bottom: 0, below: false },
      busy,
      onCreate: (...args: unknown[]) => {
        made.push(args);
        busy = true;
        tree.update(render());
      },
      onCancel: () => {},
    });
  act(() => {
    tree = create(render());
  });
  act(() => tree.root.find((n) => n.type === "button" && n.props["aria-label"] === "Comment").props.onClick());
  act(() => tree.root.find((n) => n.type === "textarea").props.onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {}, stopPropagation: () => {} }));
  act(() => tree.root.find((n) => n.type === "textarea").props.onKeyDown({ key: "Enter", shiftKey: false, nativeEvent: { isComposing: false }, preventDefault: () => {}, stopPropagation: () => {} }));
  assert.equal(made.length, 1);
  act(() => tree.unmount());
});

test("Underline is made in the underline colour, and Highlight in the highlight colour", () => {
  const made: unknown[] = [];
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      createElement(SelectionCreateBar, {
        at: { x: 0, top: 0, bottom: 0, below: false },
        highlightColour: "#ff6666",
        underlineColour: "#2ea8e5",
        onCreate: (...args: unknown[]) => made.push(args),
        onCancel: () => {},
      }),
    );
  });
  const button = (label: string) => tree.root.find((n) => n.type === "button" && n.props["aria-label"] === label);
  act(() => button("Underline").props.onClick());
  act(() => button("Highlight").props.onClick());
  assert.deepEqual(made, [
    ["underline", "#2ea8e5"],
    ["highlight", "#ff6666"],
  ]);
  act(() => tree.unmount());
});

test("Shift+Enter in the comment box is a newline, not a save (P6)", () => {
  const made: unknown[] = [];
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      createElement(SelectionCreateBar, {
        at: { x: 0, top: 0, bottom: 0, below: false },
        onCreate: (...args: unknown[]) => made.push(args),
        onCancel: () => {},
      }),
    );
  });
  act(() => tree.root.find((n) => n.type === "button" && n.props["aria-label"] === "Comment").props.onClick());
  let prevented = false;
  act(() =>
    tree.root.find((n) => n.type === "textarea").props.onKeyDown({
      key: "Enter",
      shiftKey: true,
      nativeEvent: { isComposing: false },
      preventDefault: () => (prevented = true),
      stopPropagation: () => {},
    }),
  );
  assert.equal(made.length, 0);
  assert.equal(prevented, false);
  act(() => tree.unmount());
});

test("Copy quote + cite shows only when there are selected words (P9)", () => {
  const bar = (quote?: string) => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = create(
        createElement(SelectionCreateBar, {
          at: { x: 0, top: 0, bottom: 0, below: false },
          quote,
          paperTitle: "A paper",
          onCreate: () => {},
          onCancel: () => {},
        }),
      );
    });
    const found = tree.root.findAll((n) => n.type === "button" && n.props["aria-label"] === "Copy quote + cite").length;
    act(() => tree.unmount());
    return found;
  };
  assert.equal(bar(), 0);
  assert.equal(bar("some words"), 1);
});
