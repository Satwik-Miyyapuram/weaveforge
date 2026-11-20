/**
 * One keystroke flattens the document once (0.9.6 N9).
 *
 * A keystroke fired `input`, `keyup` and CodeMirror's change report, and each
 * one called `doc.toString()` on the whole note. CodeMirror documents are
 * immutable, so the text is read once per document version and reused.
 * The live preview renders a deferred copy of the text, so the parse yields to
 * typing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";

import { docText } from "../ui/document-host";
import { LivePreview } from "../ui/md-live-preview";

function fakeDoc(text: string) {
  let calls = 0;
  return {
    toString() {
      calls += 1;
      return text;
    },
    get calls() {
      return calls;
    },
  };
}

test("the same document version is flattened once", () => {
  const textOf = docText();
  const doc = fakeDoc("# Hello");
  assert.equal(textOf(doc), "# Hello");
  assert.equal(textOf(doc), "# Hello");
  assert.equal(textOf(doc), "# Hello");
  assert.equal(doc.calls, 1);
});

test("a new document version is read again", () => {
  const textOf = docText();
  const first = fakeDoc("a");
  const second = fakeDoc("ab");
  assert.equal(textOf(first), "a");
  assert.equal(textOf(second), "ab");
  assert.equal(textOf(first), "a");
  assert.equal(first.calls, 2);
  assert.equal(second.calls, 1);
});

test("each host keeps its own cache", () => {
  const a = docText();
  const b = docText();
  const doc = fakeDoc("x");
  a(doc);
  b(doc);
  assert.equal(doc.calls, 2);
});

test("the live preview still renders the live text on first paint", () => {
  const html = renderToStaticMarkup(
    <LivePreview mode="side" liveBody="live words" savedBody="saved" preview={(text) => <p>{text}</p>}>
      <div />
    </LivePreview>,
  );
  assert.match(html, /<p>live words<\/p>/);
});
