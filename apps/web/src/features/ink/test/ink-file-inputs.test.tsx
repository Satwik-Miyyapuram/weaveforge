/**
 * The hidden file pickers must not re-render with the ink host: React 19 re-sets an
 * input's `type` and `name` on every update, which is a DOM mutation per pen move
 * (.agents/ui-layers.md input budget). A changed handler still takes the pick.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, createRef } from "react";
import { act, create, type ReactTestInstance } from "react-test-renderer";

import { InkFileInputs, type InkFileHandlers } from "../ui/ink-file-inputs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("a host re-render with new handlers does not re-render the pickers, and the newest handler gets the file", () => {
  const pdfInputRef = createRef<HTMLInputElement>();
  const imageInputRef = createRef<HTMLInputElement>();
  const handlersRef: { current: InkFileHandlers } = { current: { onPageFile: () => {}, onImageFile: () => {} } };
  const props = { pdfInputRef, imageInputRef, handlersRef };
  let root!: ReturnType<typeof create>;
  act(() => {
    root = create(createElement(InkFileInputs, props));
  });
  const pageBefore = root.root.findAllByType("input")[0]!;

  const picked: string[] = [];
  handlersRef.current = { onPageFile: (f) => picked.push(`page ${f.name}`), onImageFile: (f) => picked.push(`image ${f.name}`) };
  act(() => {
    root.update(createElement(InkFileInputs, { ...props }));
  });
  const [pageAfter, imageAfter] = root.root.findAllByType("input") as [ReactTestInstance, ReactTestInstance];
  assert.equal(pageAfter.props, pageBefore.props, "pickers re-rendered");

  for (const [input, name] of [[pageAfter, "a.pdf"], [imageAfter, "b.png"]] as const) {
    const target = { files: [{ name }], value: "x" };
    input.props.onChange({ target });
    assert.equal(target.value, "");
  }
  assert.deepEqual(picked, ["page a.pdf", "image b.png"]);
});
