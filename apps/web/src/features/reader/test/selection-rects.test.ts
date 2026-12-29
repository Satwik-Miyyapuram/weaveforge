import assert from "node:assert/strict";
import { test } from "node:test";
import { clampRectToPage, collectPageSelectionRects } from "../ui/pdf-reader/selection-rects";

test("clampRectToPage clips overflowing rects to the PDF page and drops writing-margin rects", () => {
  const pageBox = { left: 100, top: 200, right: 500, bottom: 800 };

  // Normal line inside the page
  assert.deepEqual(clampRectToPage({ left: 120, top: 250, width: 180, height: 14 }, pageBox), {
    left: 120,
    top: 250,
    right: 300,
    bottom: 264,
    width: 180,
    height: 14,
  });

  // Rect sitting entirely in the writing margin to the right of the page is dropped
  assert.equal(clampRectToPage({ left: 520, top: 250, width: 400, height: 600 }, pageBox), null);

  // Rect spilling across the right edge into the writing margin is clamped to pageBox.right
  assert.deepEqual(clampRectToPage({ left: 450, top: 300, width: 300, height: 14 }, pageBox), {
    left: 450,
    top: 300,
    right: 500,
    bottom: 314,
    width: 50,
    height: 14,
  });
});

test("collectPageSelectionRects measures only intersecting text nodes, ignoring wrapper containers", () => {
  const textA = { data: "embodied collaboration should be eval-", length: 38 } as unknown as Text;
  const textWhitespace = { data: "   \n  ", length: 6 } as unknown as Text;
  const textB = { data: "uated not only by whether", length: 25 } as unknown as Text;

  const rectsByNode = new Map<Node, { left: number; top: number; width: number; height: number }[]>([
    [textA, [{ left: 300, top: 750, width: 180, height: 12 }]],
    [textB, [{ left: 120, top: 220, width: 160, height: 12 }]],
  ]);

  let currentNode: Node | null = null;
  let currentStart = 0;
  let currentEnd = 0;
  const fakeDoc = {
    createTreeWalker: () => {
      const nodes: Node[] = [textA, textWhitespace, textB];
      let idx = 0;
      return { nextNode: () => nodes[idx++] ?? null };
    },
    createRange: () => ({
      setStart(n: Node, off: number) {
        currentNode = n;
        currentStart = off;
      },
      setEnd(_n: Node, off: number) {
        currentEnd = off;
      },
      getClientRects() {
        if (!currentNode || currentEnd <= currentStart) return [];
        return rectsByNode.get(currentNode) ?? [];
      },
    }),
  };

  const fakeLayer = { ownerDocument: fakeDoc } as unknown as Element;
  const domRange = {
    startContainer: textA,
    startOffset: 0,
    endContainer: textB,
    endOffset: 14,
    intersectsNode: (n: Node) => n === textA || n === textWhitespace || n === textB,
  };

  const page2Box = { left: 100, top: 200, right: 500, bottom: 800 };
  const got = collectPageSelectionRects(domRange, fakeLayer, page2Box);

  // Only real text rects are returned; whitespace is skipped and no giant wrapper rect exists.
  assert.equal(got.length, 2);
  assert.equal(got[0]!.height, 12);
  assert.equal(got[1]!.height, 12);
});
