import { before, test } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { markerPath } from "@/features/papers/infrastructure/paper-id-strip";
import { RefusingSecretsStore } from "@/backend/providers/files/refusing-secrets-store";
import { wireFileBackend } from "@/backend/providers/files/wire-file-backend";
import { MemorySettings } from "@/backend/providers/files/test/memory-settings";
import { noAccountPaperIdStrip } from "../no-account-file-backend";

before(loadTestCore);

const ALPHA = "papers/alpha.paper.md";

// 0.9.8: without an account there are no shares, so the id strip runs on every paper.
test("no-account: the strip options strip a stamped paper id and write the marker", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.writeFile(ALPHA, "---\nweaveforge-id: p-1\nweaveforge-type: paper\nwf: 99\ntitle: Alpha\n---\nbody\n");
  const files = wireFileBackend({
    fs,
    settings: new MemorySettings(),
    secrets: new RefusingSecretsStore(),
    paperIdStrip: noAccountPaperIdStrip({ projectId: null }),
  });
  await files.paperRepository.list();
  assert.doesNotMatch(await fs.readText(ALPHA), /weaveforge-id/);
  assert.ok(await fs.stat(markerPath("")));
});

test("no-account: no paper counts as shared", async () => {
  assert.equal(await noAccountPaperIdStrip({ projectId: null }).isShared("p-1"), false);
});
