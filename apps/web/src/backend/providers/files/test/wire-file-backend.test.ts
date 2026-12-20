import { before, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import type { SecretsStore } from "@/features/settings/infrastructure/parts";
import { typedCore } from "@/lib/rust-core";
import { loadTestCore } from "@/lib/test/load-test-core";
import { wireFileBackend } from "../wire-file-backend";
import { MemorySettings } from "./memory-settings";
import { getScreenCache, isScreenCacheFresh, screenCacheKey, setScreenCache } from "@/lib/cache/parts-2";

before(loadTestCore);

const A = "papers/a.paper.md";
const SECRETS: SecretsStore = {
  load: async () => ({}) as never,
  save: async () => {},
};

/**
 * T5: the file backend reaches neither the local database bridge nor PostgREST.
 * Both are counted: `queryLocalDb` on the desktop bridge and any `fetch`.
 */
const realFetch = globalThis.fetch;
const realWindow = (globalThis as { window?: unknown }).window;
let fetchCalls = 0;
let localDbCalls = 0;

function installSpies(): void {
  fetchCalls = 0;
  localDbCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  (globalThis as { window?: unknown }).window = {
    weaveforge: {
      fetchTitle: async () => null,
      queryLocalDb: async () => {
        localDbCalls += 1;
        return [];
      },
    },
  };
}

afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { window?: unknown }).window = realWindow;
});

async function setup(projectRoot?: string) {
  const fs = new MemoryWorkspaceFs();
  if (projectRoot) await fs.mkdirp(projectRoot);
  const core = typedCore();
  await fs.writeFile(A, core.writePaperRow(null, { id: "a", title: "A" }) + "Body.\n");
  const settings = new MemorySettings();
  const repos = wireFileBackend({ fs, settings, secrets: SECRETS, ...(projectRoot ? { projectRoot: () => projectRoot } : {}) });
  return { repos };
}

test("wireFileBackend builds every personal repository without a database or network call", async () => {
  installSpies();
  const { repos } = await setup();
  for (const [key, repo] of Object.entries(repos)) {
    assert.ok(repo, `${key} is constructed`);
  }
  assert.equal(Object.keys(repos).length, 28, "25 personal repos + projectPrefs (0.9.15) + aiProposalStore + aiAuditStore (df26f3992)");
  assert.equal(fetchCalls, 0, "no PostgREST or other fetch while wiring");
  assert.equal(localDbCalls, 0, "no queryLocalDb while wiring");
});

test("a library pin works over files, with zero queryLocalDb and zero fetch calls", async () => {
  installSpies();
  const { repos } = await setup();
  await repos.libraryPinRepository.pin({ resourceType: "paper", resourceId: "a", ownerId: "me" });
  assert.deepEqual(await repos.paperRepository.listPinnedIds(), ["a"]);
  assert.equal(localDbCalls, 0, "queryLocalDb never called");
  assert.equal(fetchCalls, 0, "no personal-table PostgREST call");
});

test("a citation alert track works over files, with zero queryLocalDb and zero fetch calls", async () => {
  installSpies();
  // Alerts live in the open project's settings file, so the paper's project must be open.
  const { repos } = await setup("P");
  const track = await repos.citationAlertTrackRepository.track({ paperId: "a" });
  assert.equal((await repos.citationAlertTrackRepository.getByPaperId("a"))?.id, track.id);
  assert.equal(localDbCalls, 0, "queryLocalDb never called");
  assert.equal(fetchCalls, 0, "no personal-table PostgREST call");
});

// E2E: New note then a rename reopened the card grid. The vault screen's reload painted its
// cached list from before the new file, and skipped the load while that list was "fresh".
// E2E sweep: deleting the payloads instead made every next open a cold load.
test("a note written through the file backend makes the cached screens stale", async () => {
  const { repos } = await setup();
  const key = screenCacheKey(null, "vault");
  setScreenCache(key, { flat: [] }, Date.now());
  await repos.rawVaultPageRepository.add({ title: "New one", body: "" });
  assert.equal(isScreenCacheFresh(key), false, "the vault list from before the note reloads");
  assert.deepEqual(getScreenCache(key), { flat: [] }, "and still paints while it does");

  setScreenCache(key, { flat: [] }, Date.now());
  const [page] = await repos.rawVaultPageRepository.list();
  await repos.rawVaultPageRepository.update(page!.id, { title: "Renamed" });
  assert.equal(isScreenCacheFresh(key), false, "a rename makes it stale too");
});

// Dev: the 0.9.14 workspace share-key map stayed put, because only a share read (with a relay) moved it.
test("opening a project moves its old share keys in, with no relay and no share read", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("P");
  await fs.writeFile(".weaveforge/local/share-keys.json", JSON.stringify([{ path: "P/notes/x.note.md", shareKey: "k1" }]));
  const repos = wireFileBackend({ fs, settings: new MemorySettings(), secrets: SECRETS, projectRoot: () => "P" });
  await repos.graphSettingsRepository.get("P");
  assert.deepEqual(JSON.parse(await fs.readText("P/.weaveforge/local/share-keys.json")), [{ path: "notes/x.note.md", shareKey: "k1" }]);
  assert.equal(await fs.stat(".weaveforge/local/share-keys.json"), null);
});

test("a share-key move handed in is the one a project open awaits, so the relay's maps share it", async () => {
  const fs = new MemoryWorkspaceFs();
  await fs.mkdirp("P");
  let runs = 0;
  const repos = wireFileBackend({ fs, settings: new MemorySettings(), secrets: SECRETS, projectRoot: () => "P", shareKeysReady: async () => void runs++ });
  await repos.graphSettingsRepository.get("P");
  assert.ok(runs > 0);
});
