import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { useState } from "react";
import { act } from "react-test-renderer";

import { setContainerForTests } from "@/bootstrap";
import { usePinnedOwnerNames } from "@/features/sharing/ui/use-pinned-owner-names";
import { loadTestCore } from "@/lib/test/load-test-core";
import { renderHook } from "@/lib/test/react-harness";

before(async () => {
  await loadTestCore();
});

after(() => {
  setContainerForTests(null);
});

interface ScreenState {
  pinnedSharedBy: Map<string, string>;
  ownerNames: Map<string, string>;
}

test("usePinnedOwnerNames fetches newly added sharers even when prior ownerNames are resolved", async () => {
  let directoryCalls = 0;
  setContainerForTests({
    sharing: {
      listDirectory: async () => {
        directoryCalls += 1;
        return [
          { id: "u1", fullName: "Alice" },
          { id: "u2", fullName: "Bob" },
        ];
      },
    },
  } as never);

  const initial: ScreenState = {
    pinnedSharedBy: new Map([["item-1", "u1"]]),
    ownerNames: new Map([["u1", "Alice"]]),
  };

  const h = await renderHook(
    () => {
      const [data, setData] = useState<ScreenState | null>(initial);
      usePinnedOwnerNames(data, setData);
      return { data, setData };
    },
    undefined,
  );
  await h.flush();
  assert.equal(directoryCalls, 0, "all sharers already resolved; skips directory call");

  // A second shared item from a new sharer u2 arrives while u1 is already in ownerNames.
  await act(async () => {
    h.current.setData((prev) =>
      prev
        ? {
            ...prev,
            pinnedSharedBy: new Map([
              ["item-1", "u1"],
              ["item-2", "u2"],
            ]),
          }
        : prev,
    );
  });
  await h.flush();

  assert.equal(directoryCalls, 1, "fetches missing sharer u2");
  assert.equal(h.current.data?.ownerNames.get("u1"), "Alice", "retains existing resolved owner");
  assert.equal(h.current.data?.ownerNames.get("u2"), "Bob", "merges newly resolved owner");
});
