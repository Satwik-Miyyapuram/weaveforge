/**
 * Pins and backlinks do not fail silently for good (I24): a part that fails
 * to load leaves the others standing, and the load is tried again.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { act, create } from "react-test-renderer";

import { loadTestCore } from "@/lib/test/load-test-core";
import { setContainerForTests, type AppContainer } from "@/bootstrap";

before(loadTestCore);
after(() => setContainerForTests(null));
import { useAnnotationContext, type AnnotationContext } from "../ui/pdf-reader/use-annotation-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Host(props: { out: { current: AnnotationContext | null } }) {
  props.out.current = useAnnotationContext("p1", []);
  return null;
}

test("a failed pin load keeps the sections and is tried again", async () => {
  let pinCalls = 0;
  setContainerForTests({
    papers: {
      listReportSections: async () => [{ id: "s1", title: "Intro" }],
      listAnnotationPinsForPaper: async () => {
        pinCalls++;
        if (pinCalls === 1) throw new Error("offline");
        return [{ annotationKey: "k1", reportSectionId: "s1", paperId: "p1" }];
      },
    },
    vault: { listPages: async () => [] },
  } as unknown as AppContainer);
  const out: { current: AnnotationContext | null } = { current: null };
  let r!: ReturnType<typeof create>;
  await act(async () => {
    r = create(createElement(Host, { out }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.deepEqual(out.current!.reportSections, [{ id: "s1", title: "Intro" }], "sections survive");
  assert.equal(out.current!.pinsByKey.size, 0);

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
  });
  assert.equal(pinCalls, 2, "tried again");
  assert.equal(out.current!.pinsByKey.get("k1"), "s1");
  act(() => r.unmount());
});
