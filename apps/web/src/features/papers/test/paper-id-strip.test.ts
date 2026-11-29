import { before, test } from "node:test";
import assert from "node:assert/strict";
import type { IWorkspaceFs } from "@weaveforge/core";
import { MemoryWorkspaceFs } from "@core-test/memory-workspace-fs";
import { loadTestCore } from "@/lib/test/load-test-core";
import { typedCore } from "@/lib/rust-core";
import { FilePaperRepository } from "../infrastructure/file-paper-repository";
import { stripPaperIds, markerPath, removeIdLine, paperIdStripOnOpen } from "../infrastructure/paper-id-strip";
import { legacyPaperIds, readLegacyIdMap } from "../infrastructure/paper-id-map";

before(async () => {
  await loadTestCore();
});

const ROOT = "thesis";
const noneShared = async (): Promise<boolean> => false;
const PINS = `${ROOT}/.weaveforge/annotation-pins.json`;
const ALPHA = `${ROOT}/papers/alpha.paper.md`;
const BETA = `${ROOT}/papers/beta.paper.md`;
const GAMMA = `${ROOT}/papers/gamma.paper.md`;

/** A 0.9.7 paper file: its id stamped in the frontmatter. */
function stamped(id: string, title: string, extra = ""): string {
  return `---\nweaveforge-id: ${id}\nweaveforge-type: paper\nwf: 99\ntitle: ${title}\n${extra}---\nbody of ${title}\n`;
}

/** A 0.9.8 paper file: no id in the frontmatter. */
function unstamped(title: string): string {
  return `---\nweaveforge-type: paper\nwf: 99\ntitle: ${title}\n---\nbody of ${title}\n`;
}

/** A workspace holding these files. */
async function fsWith(files: Record<string, string>): Promise<MemoryWorkspaceFs> {
  const fs = new MemoryWorkspaceFs();
  for (const [path, text] of Object.entries(files)) await fs.writeFile(path, text);
  return fs;
}

/** Settings held in memory with the get/set shape the file settings section has. */
function memorySettings(initial: Record<string, unknown>) {
  const data = structuredClone(initial) as Record<string, unknown>;
  const section = {
    get(key: readonly string[]): unknown {
      let value: unknown = data;
      for (const part of key) value = (value as Record<string, unknown> | undefined)?.[part];
      return value;
    },
    set(key: readonly string[], value: unknown): void {
      let node = data as Record<string, unknown>;
      for (const part of key.slice(0, -1)) {
        node[part] ??= {};
        node = node[part] as Record<string, unknown>;
      }
      const last = key[key.length - 1]!;
      if (value === undefined) delete node[last];
      else node[last] = value;
    },
  };
  return { data, section };
}

/** Every write the pass makes, in order, with the text it wrote. */
function recordingFs(fs: IWorkspaceFs, failOn?: (path: string, count: number) => boolean) {
  const writes: { path: string; text: string }[] = [];
  let failures = 0;
  const wrap = (text: string, path: string): void => {
    if (failOn?.(path, writes.length)) {
      failures += 1;
      throw new Error(`disk full at ${path}`);
    }
    writes.push({ path, text });
  };
  const proxy = new Proxy(fs, {
    get(target, key) {
      if (key === "writeTextIf") {
        return async (path: string, text: string, expected: string | null) => {
          wrap(text, path);
          return target.writeTextIf!(path, text, expected);
        };
      }
      if (key === "writeFile") {
        return async (path: string, data: Uint8Array | string) => {
          wrap(typeof data === "string" ? data : new TextDecoder().decode(data), path);
          return target.writeFile(path, data);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { fs: proxy as IWorkspaceFs, writes, failures: () => failures };
}

function pinRow(id: string, paperId: string, annotationKey: string) {
  return { id, paperId, annotationKey, reportSectionId: "s1", createdAt: "2026-01-01T00:00:00.000Z" };
}

test("strip: a stamped paper loses its id and is still read by its path", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha") });
  const { section } = memorySettings({});
  const result = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: section });
  assert.equal(result.status, "done");
  const text = await fs.readText(ALPHA);
  assert.doesNotMatch(text, /weaveforge-id/);
  assert.match(text, /title: Alpha/);
  const repo = new FilePaperRepository(fs, ROOT);
  assert.equal((await repo.getById(ALPHA))?.title, "Alpha");
});

test("strip: pins are rekeyed from the stamped id to the path", async () => {
  const fs = await fsWith({
    [ALPHA]: stamped("p-1", "Alpha"),
    [PINS]: JSON.stringify([pinRow("pin-1", "p-1", "k1")]),
  });
  await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: memorySettings({}).section });
  const rows = JSON.parse(await fs.readText(PINS)) as { paperId: string; annotationKey: string }[];
  assert.deepEqual(
    rows.map((row) => [row.paperId, row.annotationKey]),
    [[ALPHA, "k1"]],
  );
});

test("strip: citation alerts are rekeyed to the path and the old key is gone", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha") });
  const settings = memorySettings({ citationAlerts: { "p-1": { paperId: "p-1", last: 3 } } });
  await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.deepEqual(settings.data.citationAlerts, { [ALPHA]: { paperId: "p-1", last: 3 } });
});

test("strip: annotation records are rekeyed to the path of their paper", async () => {
  const sidecar = typedCore().annotationsFilePath(ALPHA);
  const rows = [{ id: "a1", paperId: "p-1", pageIndex: 0, kind: "highlight", text: "x" }];
  const fs = await fsWith({
    [ALPHA]: stamped("p-1", "Alpha"),
    [sidecar]: typedCore().renderAnnotationsFile(rows as never),
  });
  await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: memorySettings({}).section });
  const after = typedCore().parseAnnotationsFile(await fs.readText(sidecar)) as unknown as { paperId: string }[];
  assert.equal(after[0]!.paperId, ALPHA);
});

test("strip: the paper's frontmatter id is dropped after its pins and settings are rekeyed", async () => {
  const fs = await fsWith({
    [ALPHA]: stamped("p-1", "Alpha"),
    [PINS]: JSON.stringify([pinRow("pin-1", "p-1", "k1")]),
  });
  const settings = memorySettings({ citationAlerts: { "p-1": { paperId: "p-1" } } });
  const rec = recordingFs(fs);
  await stripPaperIds({ isShared: noneShared, fs: rec.fs, root: ROOT, settings: settings.section });
  const pinWrite = rec.writes.findIndex((write) => write.path === PINS);
  const paperWrite = rec.writes.findIndex((write) => write.path === ALPHA);
  assert.ok(pinWrite >= 0 && paperWrite > pinWrite, `pins written at ${pinWrite}, paper at ${paperWrite}`);
  assert.deepEqual(Object.keys(settings.data.citationAlerts as object), [ALPHA]);
});

test("strip: a second run changes nothing once the marker is written", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha") });
  const settings = memorySettings({});
  await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.ok(await fs.stat(markerPath(ROOT)), "marker written");
  const rec = recordingFs(fs);
  const again = await stripPaperIds({ isShared: noneShared, fs: rec.fs, root: ROOT, settings: settings.section });
  assert.equal(again.status, "already-done");
  assert.equal(rec.writes.length, 0);
});

test("strip: a crash mid-pass leaves every paper readable, and a rerun finishes it", async () => {
  const fs = await fsWith({
    [ALPHA]: stamped("p-1", "Alpha"),
    [BETA]: stamped("p-2", "Beta"),
  });
  const settings = memorySettings({});
  // The second paper's drop write fails, as a crash or disk error would.
  const broken = recordingFs(fs, (path) => path === BETA);
  const first = await stripPaperIds({ isShared: noneShared, fs: broken.fs, root: ROOT, settings: settings.section });
  assert.equal(first.status, "incomplete");
  assert.equal(await fs.stat(markerPath(ROOT)), null, "no marker after an incomplete pass");
  assert.doesNotMatch(await fs.readText(ALPHA), /weaveforge-id/);
  assert.match(await fs.readText(BETA), /weaveforge-id: p-2/, "failed file keeps its id");
  const repo = new FilePaperRepository(fs, ROOT);
  // The failed paper is still stamped, so the repository knows it by its old id.
  assert.equal((await repo.getById("p-2"))?.title, "Beta");

  const rerun = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.equal(rerun.status, "done");
  assert.doesNotMatch(await fs.readText(BETA), /weaveforge-id/);
  assert.ok(await fs.stat(markerPath(ROOT)));
});

test("strip: conflict copies are skipped and left byte-identical", async () => {
  const conflict = `${ROOT}/papers/alpha (conflict).paper.md`;
  // A conflict copy has `conflictOf:` in place of its `weaveforge-id:` line.
  const text = stamped("p-1", "Alpha").replace("weaveforge-id: p-1", "conflictOf: p-1");
  const fs = await fsWith({ [conflict]: text });
  const result = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: memorySettings({}).section });
  assert.equal(await fs.readText(conflict), text);
  assert.deepEqual(result.skipped, [conflict]);
});

test("strip: a paper whose id is kept keeps its id, pins and settings", async () => {
  const fs = await fsWith({
    [ALPHA]: stamped("p-1", "Alpha"),
    [BETA]: stamped("p-2", "Beta"),
    [PINS]: JSON.stringify([pinRow("pin-1", "p-2", "k1")]),
  });
  const settings = memorySettings({ citationAlerts: { "p-2": { paperId: "p-2" } } });
  const result = await stripPaperIds({ fs, root: ROOT, settings: settings.section, isShared: async (id: string) => id === "p-2" });
  assert.equal(result.status, "done");
  assert.match(await fs.readText(BETA), /weaveforge-id: p-2/);
  assert.deepEqual(settings.data.citationAlerts, { "p-2": { paperId: "p-2" } });
  const rows = JSON.parse(await fs.readText(PINS)) as { paperId: string }[];
  assert.equal(rows[0]!.paperId, "p-2");
});

test("strip: two files with the same id are both skipped, never guessed", async () => {
  const fs = await fsWith({
    [ALPHA]: stamped("p-1", "Alpha"),
    [GAMMA]: stamped("p-1", "Gamma"),
  });
  const before = { alpha: await fs.readText(ALPHA), gamma: await fs.readText(GAMMA) };
  const result = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: memorySettings({}).section });
  assert.equal(await fs.readText(ALPHA), before.alpha);
  assert.equal(await fs.readText(GAMMA), before.gamma);
  assert.deepEqual(result.skipped.sort(), [ALPHA, GAMMA].sort());
});

test("strip: papers without an id are untouched and not reported as skipped", async () => {
  const fs = await fsWith({ [ALPHA]: unstamped("Alpha") });
  const text = await fs.readText(ALPHA);
  const result = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: memorySettings({}).section });
  assert.equal(await fs.readText(ALPHA), text);
  assert.deepEqual(result.skipped, []);
  assert.equal(result.status, "done");
});

test("open: the repository runs the pass once, before its first read", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha") });
  let opened = 0;
  const repo = new FilePaperRepository(fs, ROOT, {
    onOpen: async () => {
      opened += 1;
      await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: memorySettings({}).section });
    },
  });
  const listed = await repo.list();
  await repo.list();
  assert.equal(opened, 1);
  assert.deepEqual(
    listed.map((paper) => paper.id),
    [ALPHA],
  );
});

test("removeIdLine: the id line is dropped when it is the last frontmatter key", () => {
  const text = "---\nweaveforge-type: paper\nwf: 99\nweaveforge-id: p-1\n---\nbody\n";
  assert.equal(removeIdLine(text), "---\nweaveforge-type: paper\nwf: 99\n---\nbody\n");
});

test("removeIdLine: CRLF frontmatter loses its id line and keeps the CRLF endings", () => {
  const text = "---\r\nweaveforge-id: p-1\r\nweaveforge-type: paper\r\n---\r\nbody\r\n";
  assert.equal(removeIdLine(text), "---\r\nweaveforge-type: paper\r\n---\r\nbody\r\n");
});

test("removeIdLine: a quoted id is removed, and a quoted id line is still recognised", () => {
  const text = '---\nweaveforge-id: "p-1"\nweaveforge-type: paper\n---\nbody\n';
  assert.equal(removeIdLine(text), "---\nweaveforge-type: paper\n---\nbody\n");
});

test("removeIdLine: a body line that starts with weaveforge-id is never touched", () => {
  const text = "---\nweaveforge-type: paper\n---\nweaveforge-id: not-frontmatter\n";
  assert.equal(removeIdLine(text), null);
});

test("strip: settings are flushed before a paper's id is dropped", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha") });
  // Settings held in a buffer until flush(), as the file settings section does.
  const durable: Record<string, unknown> = { citationAlerts: { "p-1": { seen: true } } };
  let pending: Record<string, unknown> | null = null;
  const buffered = {
    get(key: readonly string[]): unknown {
      let value: unknown = pending ?? durable;
      for (const part of key) value = (value as Record<string, unknown> | undefined)?.[part];
      return value;
    },
    set(key: readonly string[], value: unknown): void {
      pending ??= structuredClone(durable);
      let node = pending as Record<string, unknown>;
      for (const part of key.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
      const last = key[key.length - 1]!;
      if (value === undefined) delete node[last];
      else node[last] = value;
    },
    async flush(): Promise<void> {
      if (pending) Object.assign(durable, pending);
      pending = null;
    },
  };
  // At the moment the paper's frontmatter is rewritten, the settings move must already be durable.
  let durableAtDrop: unknown = "not written";
  const probed = recordingFs(fs, (path) => {
    if (path === ALPHA) durableAtDrop = structuredClone(durable.citationAlerts);
    return false;
  });
  await stripPaperIds({ isShared: noneShared, fs: probed.fs, root: ROOT, settings: buffered });
  assert.deepEqual(durableAtDrop, { [ALPHA]: { seen: true } });
});

const OLD_PDF = `${ROOT}/papers/pdf/p-1.pdf`;
const NEW_PDF = `${ROOT}/papers/alpha.pdf`;
const OLD_HTML = `${ROOT}/papers/html/p-1.html`;
const NEW_HTML = `${ROOT}/papers/alpha.html`;
const PDF_BYTES = new Uint8Array([37, 80, 68, 70, 0, 1, 2, 255]);

test("strip: the PDF moves beside the paper at its path, and the old copy goes after the drop", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [OLD_PDF]: "" });
  await fs.writeFile(OLD_PDF, PDF_BYTES);
  const settings = memorySettings({});
  const result = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.equal(result.status, "done");
  assert.deepEqual(await fs.readFile(NEW_PDF), PDF_BYTES);
  assert.equal(await fs.stat(OLD_PDF), null, "old PDF removed once the paper is id-less");
});

test("strip: a PDF already at the path with other bytes is never overwritten, and the paper keeps its id", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [OLD_PDF]: "", [NEW_PDF]: "" });
  await fs.writeFile(OLD_PDF, PDF_BYTES);
  await fs.writeFile(NEW_PDF, new Uint8Array([9, 9, 9]));
  const settings = memorySettings({});
  const result = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.deepEqual(await fs.readFile(NEW_PDF), new Uint8Array([9, 9, 9]), "other file untouched");
  assert.deepEqual(await fs.readFile(OLD_PDF), PDF_BYTES, "old PDF kept");
  assert.match(await fs.readText(ALPHA), /weaveforge-id: p-1/, "paper keeps its id so its PDF stays reachable");
  assert.ok(result.skipped.includes(ALPHA));
});

test("strip: a PDF copied before a crash is not lost; the rerun finishes the move", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [OLD_PDF]: "" });
  await fs.writeFile(OLD_PDF, PDF_BYTES);
  const settings = memorySettings({});
  const broken = recordingFs(fs, (path) => path === ALPHA);
  await stripPaperIds({ isShared: noneShared, fs: broken.fs, root: ROOT, settings: settings.section });
  assert.deepEqual(await fs.readFile(OLD_PDF), PDF_BYTES, "old PDF kept while the id is still stamped");
  assert.deepEqual(await fs.readFile(NEW_PDF), PDF_BYTES);
  const rerun = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.equal(rerun.status, "done");
  assert.equal(await fs.stat(OLD_PDF), null);
  assert.deepEqual(await fs.readFile(NEW_PDF), PDF_BYTES);
});

test("strip: the HTML cache moves beside the paper at its path, with the same collision rule", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [OLD_HTML]: "<p>old</p>" });
  const settings = memorySettings({});
  await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings: settings.section });
  assert.equal(await fs.readText(NEW_HTML), "<p>old</p>");
  assert.equal(await fs.stat(OLD_HTML), null);
});

test("strip: when the share check fails the pass changes nothing and writes no marker", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [PINS]: JSON.stringify([]) });
  const before = await fs.readText(ALPHA);
  const settings = memorySettings({ citationAlerts: { "p-1": { seen: true } } });
  await assert.rejects(
    stripPaperIds({
      fs,
      root: ROOT,
      settings: settings.section,
      isShared: async () => {
        throw new Error("offline");
      },
    }),
    /offline/,
  );
  assert.equal(await fs.readText(ALPHA), before);
  assert.deepEqual(settings.data.citationAlerts, { "p-1": { seen: true } });
  assert.equal(await fs.stat(markerPath(ROOT)), null);
});

test("open: a second project folder gets its own pass, and a write waits for it", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [`beta/${ALPHA}`]: stamped("p-2", "Beta") });
  let folder = ROOT;
  const opened: string[] = [];
  const repo = new FilePaperRepository(fs, () => folder, {
    onOpen: async () => {
      opened.push(folder);
    },
  });
  await repo.list();
  await repo.list();
  folder = "beta";
  await repo.list();
  assert.deepEqual(opened, [ROOT, "beta"]);
  // A save on a folder not yet opened runs that folder's pass before it writes.
  folder = "gamma";
  await repo.save({ id: "x", title: "New", abstract: "", createdAt: "", updatedAt: "" } as never);
  assert.deepEqual(opened, [ROOT, "beta", "gamma"]);
});

test("strip: the old id to path map is saved, survives the marker, and onStripped hears it", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [BETA]: stamped("p-2", "Beta") });
  const heard: Record<string, string>[] = [];
  const settings = memorySettings({}).section;
  await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings, onStripped: (moved) => void heard.push(moved) });
  assert.deepEqual([...heard], [{ "p-1": ALPHA, "p-2": BETA }]);
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), { "p-1": ALPHA, "p-2": BETA });
  const rerun = await stripPaperIds({ isShared: noneShared, fs, root: ROOT, settings, onStripped: (moved) => void heard.push(moved) });
  assert.equal(rerun.status, "already-done");
  assert.equal(heard.length, 1, "nothing moved on the rerun");
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), { "p-1": ALPHA, "p-2": BETA });
});

test("strip: a run that fails on one paper still saves the map of the ones it dropped", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [BETA]: stamped("p-2", "Beta") });
  const broken = recordingFs(fs, (path) => path === BETA);
  const result = await stripPaperIds({ isShared: noneShared, fs: broken.fs, root: ROOT, settings: memorySettings({}).section });
  assert.equal(result.status, "incomplete");
  // The map names a paper before its drop; a still-stamped entry is harmless (findById matches the path).
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), { "p-1": ALPHA, "p-2": BETA });
});

test("strip: a missing or unreadable map file reads as empty", async () => {
  const fs = await fsWith({ [`${ROOT}/.weaveforge/paper-id-map.json`]: "not json" });
  assert.deepEqual(await readLegacyIdMap(fs, ROOT), {});
  assert.deepEqual(await readLegacyIdMap(await fsWith({}), ROOT), {});
});

test("open: the hook makes the old id to path map available to this session", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-open", "Alpha") });
  await paperIdStripOnOpen(fs, ROOT, memorySettings({}).section, noneShared)();
  assert.equal(legacyPaperIds().get("p-open"), ALPHA);
});

test("strip: onNotice hears the skipped and failed counts once, and not at all on a clean run", async () => {
  const conflict = `${ROOT}/papers/alpha (conflict).paper.md`;
  const conflictText = stamped("p-1", "Alpha").replace("weaveforge-id: p-1", "conflictOf: p-1");
  const heard: { skipped: number; failed: number }[] = [];
  const onNotice = (n: { skipped: number; failed: number }) => void heard.push(n);

  const clean = await fsWith({ [BETA]: stamped("p-2", "Beta") });
  await stripPaperIds({ isShared: noneShared, fs: clean, root: ROOT, settings: memorySettings({}).section, onNotice });
  assert.deepEqual(heard, [], "a clean run says nothing");

  const skipping = await fsWith({ [conflict]: conflictText, [BETA]: stamped("p-2", "Beta") });
  await stripPaperIds({ isShared: noneShared, fs: skipping, root: ROOT, settings: memorySettings({}).section, onNotice });
  assert.deepEqual(heard, [{ skipped: 1, failed: 0 }]);
  await stripPaperIds({ isShared: noneShared, fs: skipping, root: ROOT, settings: memorySettings({}).section, onNotice });
  assert.equal(heard.length, 1, "the marker stops a second notice");

  const failing = await fsWith({ [ALPHA]: stamped("p-1", "Alpha"), [BETA]: stamped("p-3", "Beta") });
  const broken = recordingFs(failing, (path) => path === BETA);
  await stripPaperIds({ isShared: noneShared, fs: broken.fs, root: ROOT, settings: memorySettings({}).section, onNotice });
  assert.deepEqual(heard[1], { skipped: 0, failed: 1 });
});

test("the open hook records the id map of the root it started in, even when the root moves mid-pass", async () => {
  const fs = await fsWith({ [ALPHA]: stamped("p-9", "Alpha") });
  const settings = memorySettings({}).section;
  let current = ROOT;
  const hook = paperIdStripOnOpen(fs, () => current, settings, async () => {
    current = "elsewhere";
    return false;
  });

  await hook();

  assert.equal(legacyPaperIds().get("p-9"), ALPHA, "the map of the starting root is remembered");
});
