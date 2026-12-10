import { before, test } from "node:test";
import assert from "node:assert/strict";
import { CURRENT_DISCLAIMER_VERSION } from "@weaveforge/core";
import type { Secrets, SecretsStore } from "@/features/settings/infrastructure/parts";
import { loadTestCore } from "@/lib/test/load-test-core";
import {
  FileBibliographyCollectionStore,
  FileDashboardLayoutRepository,
  FileGraphSettingsRepository,
  FileIntegrationsStore,
  FileQuotationTypeRepository,
  FileSettingsRepository,
  moveProjectSettings,
} from "../file-settings-repos";
import { MemorySettings } from "./memory-settings";

before(loadTestCore);

class MemorySecrets implements SecretsStore {
  value: Secrets = {};
  load(): Promise<Secrets> {
    return Promise.resolve({ ...this.value });
  }
  save(secrets: Secrets): Promise<void> {
    this.value = { ...secrets };
    return Promise.resolve();
  }
}

type Layout = Parameters<FileDashboardLayoutRepository["save"]>[1];
type GraphState = Parameters<FileGraphSettingsRepository["save"]>[1];

test("T4: dashboard layout and graph state round-trip per project; save replaces", async () => {
  const settings = new MemorySettings();
  const dashboard = new FileDashboardLayoutRepository(settings);
  const graph = new FileGraphSettingsRepository(settings);
  assert.equal(await dashboard.get("p1"), null);
  assert.equal(await graph.get("p1"), null);
  const layout = { widgets: [{ id: "w", kind: "ünïcode" }] } as unknown as Layout;
  const second = { widgets: [] } as unknown as Layout;
  await dashboard.save("p1", layout);
  assert.deepEqual(await dashboard.get("p1"), layout);
  await dashboard.save("p1", second);
  assert.deepEqual(await dashboard.get("p1"), second);
  assert.equal(await dashboard.get("p2"), null);
  const state = { layout: "force", zoom: 1.5 } as unknown as GraphState;
  await graph.save("p1", state);
  assert.deepEqual(await graph.get("p1"), state);
  assert.deepEqual(settings.doc, { dashboard: { p1: second }, graph: { p1: state } });
});

test("a read made before the settings file has loaded waits for it, so a launch read never sees an empty file", async () => {
  let finish!: () => void;
  const settings = new (class extends MemorySettings {
    readonly first = new Promise<void>((r) => (finish = r));
    loaded(): Promise<void> {
      return this.first;
    }
  })();
  const state = { settings: { showAutoStyle: false } } as unknown as GraphState;
  const layout = { widgets: [] } as unknown as Layout;
  const graph = new FileGraphSettingsRepository(settings).get("p1");
  const dashboard = new FileDashboardLayoutRepository(settings).get("p1");
  const collection = new FileBibliographyCollectionStore(settings).getCollection("p1");
  settings.doc = { graph: { p1: state }, dashboard: { p1: layout }, integrations: { zoteroCollection: { p1: "K" } } };
  finish();
  assert.deepEqual(await graph, state);
  assert.deepEqual(await dashboard, layout);
  assert.equal(await collection, "K");
});

test("T4: quotation types round-trip per paper and annotation; save keeps createdAt; remove drops one", async () => {
  const settings = new MemorySettings();
  const repo = new FileQuotationTypeRepository(settings);
  assert.deepEqual(await repo.listForPaper("a"), []);
  const first = await repo.save({ paperId: "a", annotationKey: "K1", quotationType: "direct" });
  assert.equal(first.id, "a:K1");
  assert.equal(first.quotationType, "direct");
  assert.equal(first.createdAt, first.updatedAt);
  await new Promise((r) => setTimeout(r, 2));
  const again = await repo.save({ paperId: "a", annotationKey: "K1", quotationType: "summary" });
  assert.equal(again.createdAt, first.createdAt);
  assert.notEqual(again.updatedAt, first.updatedAt);
  await repo.save({ paperId: "a", annotationKey: "ü2", quotationType: "paraphrase" });
  await repo.save({ paperId: "b", annotationKey: "K1", quotationType: "direct" });
  assert.deepEqual((await repo.listForPaper("a")).map((q) => [q.annotationKey, q.quotationType]), [
    ["K1", "summary"],
    ["ü2", "paraphrase"],
  ]);
  await repo.remove("a", "K1");
  await repo.remove("a", "missing");
  assert.deepEqual((await repo.listForPaper("a")).map((q) => q.id), ["a:ü2"]);
  assert.equal((await repo.listForPaper("b")).length, 1);
});

test("a hand-edited quotation type with an unknown kind is not listed", async () => {
  const settings = new MemorySettings();
  settings.doc = { quotationTypes: { a: { K: { type: "quote" }, L: { type: "direct" } } } };
  const listed = await new FileQuotationTypeRepository(settings).listForPaper("a");
  assert.deepEqual(listed, [{ id: "a:L", paperId: "a", annotationKey: "L", quotationType: "direct", createdAt: "", updatedAt: "" }]);
});

test("T4: the bibliography collection round-trips per project; null clears it", async () => {
  const settings = new MemorySettings();
  const store = new FileBibliographyCollectionStore(settings);
  assert.equal(await store.getCollection("p1"), undefined);
  await store.setCollection("p1", "ABCD1234");
  assert.equal(await store.getCollection("p1"), "ABCD1234");
  assert.equal(await store.getCollection("p2"), undefined);
  await store.setCollection("p1", null);
  assert.equal(await store.getCollection("p1"), undefined);
});

test("a renamed project's dashboard, graph, sync and Zotero keys follow it; a stale key at the new name goes", async () => {
  const settings = new MemorySettings();
  settings.set(["dashboard", "old"], { widgets: [] });
  settings.set(["graph", "old"], { settings: { hideOrphans: false } });
  settings.set(["integrations", "sync", "old", "github"], { repo: "r" });
  settings.set(["integrations", "zoteroCollection", "old"], "ABCD1234");
  settings.set(["graph", "new"], { settings: { hideOrphans: true } });
  settings.set(["dashboard", "new"], { widgets: ["stale"] });
  settings.set(["graph", "other"], { settings: {} });
  await moveProjectSettings(settings, "old", "new");
  assert.deepEqual(settings.get(["dashboard", "new"]), { widgets: [] });
  assert.deepEqual(settings.get(["graph", "new"]), { settings: { hideOrphans: false } });
  assert.deepEqual(settings.get(["integrations", "sync", "new"]), { github: { repo: "r" } });
  assert.equal(settings.get(["integrations", "zoteroCollection", "new"]), "ABCD1234");
  for (const key of [["dashboard"], ["graph"], ["integrations", "sync"], ["integrations", "zoteroCollection"]]) {
    assert.equal(settings.get([...key, "old"]), undefined, key.join("."));
  }
  assert.deepEqual(settings.get(["graph", "other"]), { settings: {} });

  // Moving again from a name with nothing stored clears what the target held.
  settings.set(["graph", "third"], { settings: { hideOrphans: false } });
  await moveProjectSettings(settings, "gone", "third");
  assert.equal(settings.get(["graph", "third"]), undefined);
});

test("a deleted project's keys go, so a new project of the same name starts on the defaults", async () => {
  const settings = new MemorySettings();
  settings.set(["graph", "p"], { settings: { hideOrphans: false } });
  settings.set(["dashboard", "p"], { widgets: [] });
  settings.set(["integrations", "sync", "p", "github"], { repo: "r" });
  settings.set(["integrations", "zoteroCollection", "p"], "K");
  settings.set(["graph", "q"], { settings: {} });
  await moveProjectSettings(settings, "p", null);
  assert.equal(await new FileGraphSettingsRepository(settings).get("p"), null);
  assert.equal(await new FileDashboardLayoutRepository(settings).get("p"), null);
  assert.equal(settings.get(["integrations", "sync", "p"]), undefined);
  assert.equal(settings.get(["integrations", "zoteroCollection", "p"]), undefined);
  assert.deepEqual(settings.get(["graph", "q"]), { settings: {} });
});

test("T4: user settings round-trip; secrets go to the secrets store and never into the file", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(settings, secrets);
  assert.deepEqual(await repo.get(), {});
  await repo.save({
    zoteroApiKey: "SECRET-zotero",
    semanticScholarKey: "SECRET-s2",
    integrations: { zotero: { apiKey: "SECRET-bag" } },
    zoteroLibrary: "users/123",
    appearance: { mode: "dark" } as never,
  });
  const text = JSON.stringify(settings.doc);
  assert.doesNotMatch(text, /SECRET/);
  assert.equal(secrets.value.zoteroApiKey, "SECRET-zotero");
  assert.deepEqual(secrets.value.integrations, { zotero: { apiKey: "SECRET-bag" } });
  const got = await repo.get();
  assert.equal(got.zoteroApiKey, "SECRET-zotero");
  assert.equal(got.semanticScholarKey, "SECRET-s2");
  assert.equal(got.zoteroLibrary, "users/123");
  assert.equal(got.appearance?.mode, "dark");
});

test("non-secret integrations survive save then reload, and stay out of the secrets store", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  await new FileSettingsRepository(settings, secrets).save({
    integrations: { github: { repo: "a/b", branch: "main" } },
    zoteroLibrary: "users/1",
  });
  const reloaded = await new FileSettingsRepository(settings, secrets).get();
  assert.deepEqual(reloaded.integrations, { github: { repo: "a/b", branch: "main" } });
  assert.equal(secrets.value.integrations, undefined);
});

test("a secret inside integrations goes to the secrets store; its plain siblings go to the file", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  await new FileSettingsRepository(settings, secrets).save({
    integrations: { github: { repo: "a/b" }, zotero: { apiKey: "SECRET-bag", library: "users/1" } },
  });
  assert.deepEqual(secrets.value.integrations, { zotero: { apiKey: "SECRET-bag" } });
  assert.doesNotMatch(JSON.stringify(settings.doc), /SECRET/);
  const reloaded = await new FileSettingsRepository(settings, secrets).get();
  assert.deepEqual(reloaded.integrations, {
    github: { repo: "a/b" },
    zotero: { apiKey: "SECRET-bag", library: "users/1" },
  });
});

test("disclaimer, appearance merge and the dismissed notice; save keeps an unset disclaimer", async () => {
  const settings = new MemorySettings();
  const repo = new FileSettingsRepository(settings, new MemorySecrets());
  await repo.saveDisclaimer("2026-01-01T00:00:00.000Z", 3);
  assert.deepEqual(await repo.getMetadata(), { disclaimerAcceptedAt: "2026-01-01T00:00:00.000Z", disclaimerVersion: 3 });
  await repo.save({ zoteroLibrary: "groups/9" });
  assert.equal((await repo.getMetadata()).disclaimerVersion, 3);
  await repo.acceptDisclaimer();
  assert.equal((await repo.getMetadata()).disclaimerVersion, CURRENT_DISCLAIMER_VERSION);
  await repo.saveAppearance({ mode: "light" } as never);
  await repo.saveAppearance({ darkTheme: "dracula" } as never);
  const appearance = (await repo.getMetadata()).appearance as Record<string, unknown>;
  assert.equal(appearance.mode, "light");
  assert.equal(appearance.darkTheme, "dracula");
  assert.equal((await repo.get()).zoteroLibrary, "groups/9");
  await repo.saveNoticeSeen("1.2.0");
  assert.equal(repo.noticeSeen(), "1.2.0");
  await assert.rejects(repo.saveNoticeSeen(""));
});

test("a failed secrets read fails get, so a save cannot wipe stored keys", async () => {
  const failing: SecretsStore = { load: () => Promise.reject(new Error("keychain locked")), save: () => Promise.resolve() };
  await assert.rejects(new FileSettingsRepository(new MemorySettings(), failing).get(), /keychain locked/);
});

test("a sync integration round-trips per project; its token goes to the secrets store, never into the file", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const store = new FileIntegrationsStore(settings, secrets);
  assert.deepEqual(await store.get("p1", "github"), {
    provider: "github",
    enabled: false,
    branch: "main",
  });
  await store.save("p1", { provider: "github", enabled: true, token: "SECRET-gh", repo: "me/lab", branch: "dev" });
  assert.deepEqual(await store.get("p1", "github"), {
    provider: "github",
    enabled: true,
    token: "SECRET-gh",
    repo: "me/lab",
    branch: "dev",
  });
  assert.deepEqual(await store.get("p2", "github"), { provider: "github", enabled: false, branch: "main" });
  assert.equal(JSON.stringify(settings).includes("SECRET-gh"), false);
  assert.equal((await secrets.load()).integrations?.["sync:p1:github"]?.token, "SECRET-gh");
});

test("a failed secrets write leaves the integration unchanged, not half-written", async () => {
  const settings = new MemorySettings();
  const failing: SecretsStore = { load: () => Promise.resolve({}), save: () => Promise.reject(new Error("keychain locked")) };
  const store = new FileIntegrationsStore(settings, failing);
  await assert.rejects(store.save("p1", { provider: "github", enabled: true, token: "SECRET-gh", branch: "dev" }), /keychain locked/);
  assert.equal(settings.get(["integrations", "sync", "p1", "github"]), undefined);
});

test("concurrent saves for different providers both keep their tokens", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const store = new FileIntegrationsStore(settings, secrets);
  await Promise.all([
    store.save("p1", { provider: "github", enabled: true, token: "SECRET-gh", branch: "main" }),
    store.save("p1", { provider: "gitlab", enabled: true, token: "SECRET-gl", branch: "main" }),
  ]);
  const stored = (await secrets.load()).integrations ?? {};
  assert.equal(stored["sync:p1:github"]?.token, "SECRET-gh");
  assert.equal(stored["sync:p1:gitlab"]?.token, "SECRET-gl");
});

test("clearing a token removes it from the secrets store", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const store = new FileIntegrationsStore(settings, secrets);
  await store.save("p1", { provider: "gitlab", enabled: true, token: "SECRET-gl", branch: "main" });
  await store.save("p1", { provider: "gitlab", enabled: true, branch: "main" });
  assert.equal((await secrets.load()).integrations?.["sync:p1:gitlab"], undefined);
  assert.equal((await store.get("p1", "gitlab")).token, undefined);
});

test("an integration's meta is on disk when save resolves, not only in memory", async () => {
  // A settings section that stages set() and commits only on flush(), like the real file.
  const staged = new Map<string, unknown>();
  const committed = new Map<string, unknown>();
  const settings = {
    get: () => undefined,
    set: (key: readonly string[], value: unknown) => {
      staged.set(key.join("/"), value);
    },
    flush: async () => {
      for (const [key, value] of staged) committed.set(key, value);
    },
  };
  const store = new FileIntegrationsStore(settings, new MemorySecrets());
  await store.save("p1", { provider: "github", enabled: true, branch: "dev" });
  assert.deepEqual(committed.get("integrations/sync/p1/github"), { provider: "github", enabled: true, branch: "dev" });
});
test("clearing a key with an empty string removes it from the secrets store", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(settings, secrets);
  await repo.save({ zoteroApiKey: "SECRET-zotero" });
  assert.equal(secrets.value.zoteroApiKey, "SECRET-zotero");
  await repo.save({ zoteroApiKey: "" });
  assert.equal(secrets.value.zoteroApiKey, undefined);
  assert.equal((await repo.get()).zoteroApiKey, undefined);
});

test("saving one secret keeps the stored integration secrets (undefined keeps, it does not wipe)", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(settings, secrets);
  await repo.save({ integrations: { zotero: { apiKey: "SECRET-bag" } } });
  await repo.save({ zoteroApiKey: "SECRET-zotero" });
  assert.deepEqual(secrets.value.integrations, { zotero: { apiKey: "SECRET-bag" } });
  assert.equal(secrets.value.zoteroApiKey, "SECRET-zotero");
});

test("field names pat and credential inside integrations are secrets, not file data", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  await new FileSettingsRepository(settings, secrets).save({
    integrations: { github: { pat: "SECRET-pat", repo: "a/b" }, other: { credential: "SECRET-cred" } },
  });
  assert.deepEqual(secrets.value.integrations, { github: { pat: "SECRET-pat" }, other: { credential: "SECRET-cred" } });
  assert.doesNotMatch(JSON.stringify(settings.doc), /SECRET/);
});
test("P1: a save for one provider keeps the stored secrets of other providers", async () => {
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(new MemorySettings(), secrets);
  await repo.save({ integrations: { zotero: { apiKey: "SECRET-A" } } });
  await repo.save({ integrations: { github: { pat: "SECRET-B" } } });
  assert.deepEqual(secrets.value.integrations, { zotero: { apiKey: "SECRET-A" }, github: { pat: "SECRET-B" } });
});

test("P1: a plain-only integrations save keeps every stored secret", async () => {
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(new MemorySettings(), secrets);
  await repo.save({ integrations: { zotero: { apiKey: "SECRET-A" } } });
  await repo.save({ integrations: { github: { repo: "a/b" } } });
  assert.deepEqual(secrets.value.integrations, { zotero: { apiKey: "SECRET-A" } });
});

test("P1: an empty string inside integrations deletes that field and keeps its siblings", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(settings, secrets);
  await repo.save({ integrations: { zotero: { apiKey: "SECRET-A", library: "users/1" } } });
  await repo.save({ integrations: { zotero: { apiKey: "" } } });
  assert.equal(secrets.value.integrations, undefined);
  assert.equal((await repo.get()).integrations?.zotero?.library, "users/1");
});

test("P1: an undefined field inside integrations keeps the stored value", async () => {
  const secrets = new MemorySecrets();
  const repo = new FileSettingsRepository(new MemorySettings(), secrets);
  await repo.save({ integrations: { zotero: { apiKey: "SECRET-A" } } });
  await repo.save({ integrations: { zotero: { apiKey: undefined } } as never });
  assert.deepEqual(secrets.value.integrations, { zotero: { apiKey: "SECRET-A" } });
});

test("D: a save merges plain integration fields; an empty string removes only that field, other providers stay", async () => {
  const settings = new MemorySettings();
  const repo = new FileSettingsRepository(settings, new MemorySecrets());
  await repo.save({ integrations: { github: { repo: "a/b", branch: "main" }, zotero: { library: "users/1" } } });
  await repo.save({ integrations: { github: { branch: "" } } });
  const after = (await repo.get()).integrations;
  assert.deepEqual(after, { github: { repo: "a/b" }, zotero: { library: "users/1" } });
});

test("P2: an accessToken-named field is a secret for both split and refusal, so the save succeeds", async () => {
  const settings = new MemorySettings();
  const secrets = new MemorySecrets();
  await new FileSettingsRepository(settings, secrets).save({
    integrations: { github: { accessToken: "SECRET-T", repo: "a/b" } },
  });
  assert.deepEqual(secrets.value.integrations, { github: { accessToken: "SECRET-T" } });
  assert.doesNotMatch(JSON.stringify(settings.doc), /SECRET/);
});
