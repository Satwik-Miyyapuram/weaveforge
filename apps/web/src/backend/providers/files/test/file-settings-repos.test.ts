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
  FileProjectPrefs,
  FileQuotationTypeRepository,
  FileSettingsRepository,
} from "../file-settings-repos";
import { FileProjectSettings } from "../project-settings";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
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

async function projects(...names: string[]): Promise<{ fs: MemoryWorkspaceFs; settings: FileProjectSettings }> {
  const fs = new MemoryWorkspaceFs();
  for (const name of names) await fs.mkdirp(name);
  return { fs, settings: new FileProjectSettings(fs) };
}

const projectFile = async (fs: MemoryWorkspaceFs, project: string) =>
  JSON.parse(await fs.readText(`${project}/.weaveforge/settings.json`)) as Record<string, unknown>;

test("T4: dashboard layout and graph state round-trip per project, in the project's own file; save replaces", async () => {
  const { fs, settings } = await projects("p1", "p2");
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
  assert.deepEqual(await projectFile(fs, "p1"), { dashboard: second, graph: state });
  assert.equal(await fs.stat("p2/.weaveforge/settings.json"), null);
});

test("T4: quotation types round-trip per paper and annotation; save keeps createdAt; remove drops one", async () => {
  const { settings } = await projects("A");
  const repo = new FileQuotationTypeRepository(settings, "A");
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

test("a path paper's quotation types live in its own project under its path there", async () => {
  const { fs, settings } = await projects("A", "B");
  const repo = new FileQuotationTypeRepository(settings, "A");
  await repo.save({ paperId: "B/papers/x.paper.md", annotationKey: "K", quotationType: "direct" });
  assert.deepEqual(Object.keys((await projectFile(fs, "B")).quotationTypes as object), ["papers/x.paper.md"]);
  assert.equal(await fs.stat("A/.weaveforge/settings.json"), null);
  assert.deepEqual((await repo.listForPaper("B/papers/x.paper.md")).map((q) => q.id), ["B/papers/x.paper.md:K"]);
});

test("a hand-edited quotation type with an unknown kind is not listed", async () => {
  const { fs, settings } = await projects("A");
  await fs.writeFile("A/.weaveforge/settings.json", JSON.stringify({ quotationTypes: { a: { K: { type: "quote" }, L: { type: "direct" } } } }));
  const listed = await new FileQuotationTypeRepository(settings, "A").listForPaper("a");
  assert.deepEqual(listed, [{ id: "a:L", paperId: "a", annotationKey: "L", quotationType: "direct", createdAt: "", updatedAt: "" }]);
});

test("T4: the bibliography collection round-trips per project; null clears it", async () => {
  const { settings } = await projects("p1", "p2");
  const store = new FileBibliographyCollectionStore(settings);
  assert.equal(await store.getCollection("p1"), undefined);
  await store.setCollection("p1", "ABCD1234");
  assert.equal(await store.getCollection("p1"), "ABCD1234");
  assert.equal(await store.getCollection("p2"), undefined);
  await store.setCollection("p1", null);
  assert.equal(await store.getCollection("p1"), undefined);
});

test("a deleted project's settings go with its folder, so a new project of the same name starts on the defaults", async () => {
  const { fs, settings } = await projects("p");
  await new FileGraphSettingsRepository(settings).save("p", { settings: { hideOrphans: false } } as unknown as GraphState);
  await new FileDashboardLayoutRepository(settings).save("p", { widgets: [] } as unknown as Layout);
  await new FileBibliographyCollectionStore(settings).setCollection("p", "K");
  await fs.remove("p", { recursive: true });
  await fs.mkdirp("p");
  assert.equal(await new FileGraphSettingsRepository(settings).get("p"), null);
  assert.equal(await new FileDashboardLayoutRepository(settings).get("p"), null);
  assert.equal(await new FileBibliographyCollectionStore(settings).getCollection("p"), undefined);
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
  const { fs, settings } = await projects("p1", "p2");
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
  assert.deepEqual(await projectFile(fs, "p1"), { sync: { github: { provider: "github", enabled: true, repo: "me/lab", branch: "dev" } } });
  assert.equal((await secrets.load()).integrations?.["sync:p1:github"]?.token, "SECRET-gh");
});

test("a failed secrets write leaves the integration unchanged, not half-written", async () => {
  const { settings } = await projects("p1");
  const failing: SecretsStore = { load: () => Promise.resolve({}), save: () => Promise.reject(new Error("keychain locked")) };
  const store = new FileIntegrationsStore(settings, failing);
  await assert.rejects(store.save("p1", { provider: "github", enabled: true, token: "SECRET-gh", branch: "dev" }), /keychain locked/);
  assert.equal(await settings.get("p1", ["sync", "github"]), undefined);
});

test("concurrent saves for different providers both keep their tokens", async () => {
  const { settings } = await projects("p1");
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
  const { settings } = await projects("p1");
  const secrets = new MemorySecrets();
  const store = new FileIntegrationsStore(settings, secrets);
  await store.save("p1", { provider: "gitlab", enabled: true, token: "SECRET-gl", branch: "main" });
  await store.save("p1", { provider: "gitlab", enabled: true, branch: "main" });
  assert.equal((await secrets.load()).integrations?.["sync:p1:gitlab"], undefined);
  assert.equal((await store.get("p1", "gitlab")).token, undefined);
});

test("a renamed project's sync tokens follow it; a deleted project's go; other projects keep theirs", async () => {
  const { settings } = await projects("old", "other");
  const secrets = new MemorySecrets();
  const store = new FileIntegrationsStore(settings, secrets);
  await store.save("old", { provider: "github", enabled: true, token: "SECRET-gh", branch: "main" });
  await store.save("old", { provider: "gitlab", enabled: true, token: "SECRET-gl", branch: "main" });
  await store.save("other", { provider: "github", enabled: true, token: "SECRET-other", branch: "main" });
  await store.moveProject("old", "new");
  assert.deepEqual(Object.keys((await secrets.load()).integrations ?? {}).sort(), ["sync:new:github", "sync:new:gitlab", "sync:other:github"]);
  await store.moveProject("new", null);
  assert.deepEqual(Object.keys((await secrets.load()).integrations ?? {}), ["sync:other:github"]);
  // A name with nothing stored changes nothing.
  await store.moveProject("gone", "third");
  assert.equal((await secrets.load()).integrations?.["sync:other:github"]?.token, "SECRET-other");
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

test("project prefs live in the project's own file; null drops one; a project with no folder keeps nothing", async () => {
  const { fs, settings } = await projects("p1");
  const prefs = new FileProjectPrefs(settings);
  assert.equal(await prefs.get("p1", "citeFormat"), undefined);
  await prefs.set("p1", "citeFormat", "latex");
  await prefs.set("p1", "overleafShown", ["a", "b"]);
  assert.deepEqual(await projectFile(fs, "p1"), { citeFormat: "latex", overleafShown: ["a", "b"] });
  await prefs.set("p1", "overleafShown", null);
  assert.deepEqual(await projectFile(fs, "p1"), { citeFormat: "latex" });
  await prefs.set("gone", "citeFormat", "latex");
  assert.equal(await prefs.get("gone", "citeFormat"), undefined);
  assert.equal(await fs.stat("gone"), null);
});
