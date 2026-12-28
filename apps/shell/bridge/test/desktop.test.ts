import { test } from "node:test";
import assert from "node:assert/strict";
import {
  desktopShim,
  tauriBinaryIpc,
  type DesktopCommands,
  type DesktopEvents,
} from "../desktop";
import type { InvokeArgs, InvokeOptions } from "../tauri-core";

type Reply =
  | { status: "ok"; data: unknown }
  | { status: "error"; error: { message: string; code?: string } };

type Answer = Reply | (() => Promise<Reply>);

/** Fake commands that record each call. Unanswered commands return ok with null data. */
function fakeCommands(answers: Record<string, Answer> = {}) {
  const calls: { cmd: string; args: unknown[] }[] = [];
  const cmds = new Proxy(
    {},
    {
      get:
        (_target, cmd: string) =>
        async (...args: unknown[]) => {
          calls.push({ cmd, args });
          const answer = answers[cmd];
          if (typeof answer === "function") return answer();
          return answer ?? { status: "ok", data: null };
        },
    },
  ) as unknown as DesktopCommands;
  return { cmds, calls };
}

/**
 * Fake shell events. Each `listen` records its handler and resolves once `gate`
 * does; the unlisten it returns counts its own calls.
 */
function fakeEvents(gate: () => Promise<void> = async () => {}) {
  const listens: { event: string; handler: (payload: unknown) => void }[] = [];
  let unlistens = 0;
  const events: DesktopEvents = {
    listen: async (event, handler) => {
      listens.push({ event, handler });
      await gate();
      return () => {
        unlistens += 1;
      };
    },
  };
  return { events, listens, unlistenCount: () => unlistens };
}

const error = (message: string): Reply => ({
  status: "error",
  error: { message },
});

function fakeBinaryInvoke(
  responder: (
    cmd: string,
    args?: InvokeArgs,
    options?: InvokeOptions,
  ) => Promise<unknown> = async () => null,
) {
  const calls: { cmd: string; args?: InvokeArgs; options?: InvokeOptions }[] = [];
  const binary = tauriBinaryIpc(async <T>(
    cmd: string,
    args?: InvokeArgs,
    options?: InvokeOptions,
  ) => {
    calls.push({ cmd, args, options });
    return (await responder(cmd, args, options)) as T;
  });
  return { binary, calls };
}

test("readVaultBytes returns a Uint8Array from binary IPC ArrayBuffer", async () => {
  const raw = new Uint8Array([0, 255, 1, 2]).buffer;
  const { binary, calls } = fakeBinaryInvoke(async () => raw);
  const bytes = await desktopShim(fakeCommands().cmds, fakeEvents().events, binary).readVaultBytes(
    "a.bin",
  );
  assert.deepEqual(bytes, new Uint8Array([0, 255, 1, 2]));
  assert.deepEqual(calls, [
    { cmd: "vault_read_bytes", args: { path: "a.bin" }, options: undefined },
  ]);
});

test("readVaultBytes distinguishes a 0-byte file from a missing file", async () => {
  const { binary: emptyBinary } = fakeBinaryInvoke(async () => new ArrayBuffer(0));
  const empty = await desktopShim(
    fakeCommands().cmds,
    fakeEvents().events,
    emptyBinary,
  ).readVaultBytes("empty.pdf");
  assert.ok(empty instanceof Uint8Array);
  assert.equal(empty.byteLength, 0);

  const { binary: missingBinary } = fakeBinaryInvoke(async () => null);
  assert.equal(
    await desktopShim(fakeCommands().cmds, fakeEvents().events, missingBinary).readVaultBytes(
      "missing.pdf",
    ),
    null,
  );
});

test("writeVaultBytes sends raw Uint8Array with percent-encoded x-wf-path header", async () => {
  const { binary, calls } = fakeBinaryInvoke(async () => undefined);
  const payload = new Uint8Array([0, 255, 1, 2]);
  await desktopShim(fakeCommands().cmds, fakeEvents().events, binary).writeVaultBytes(
    "notes/héllo world.bin",
    payload,
  );
  assert.deepEqual(calls, [
    {
      cmd: "vault_write_bytes",
      args: payload,
      options: { headers: { "x-wf-path": "notes%2Fh%C3%A9llo%20world.bin" } },
    },
  ]);
});

test("writeVaultBytes percent-encodes literal % in x-wf-path and preserves Uint8Array subarray views", async () => {
  const { binary, calls } = fakeBinaryInvoke(async () => undefined);
  const backing = new Uint8Array([9, 9, 10, 20, 30, 9]);
  const view = backing.subarray(2, 5);
  await desktopShim(fakeCommands().cmds, fakeEvents().events, binary).writeVaultBytes(
    "100%.pdf",
    view,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.cmd, "vault_write_bytes");
  assert.deepEqual(calls[0]!.options, { headers: { "x-wf-path": "100%25.pdf" } });
  assert.ok(calls[0]!.args instanceof Uint8Array);
  assert.equal(calls[0]!.args.byteOffset, 2);
  assert.equal(calls[0]!.args.byteLength, 3);
  assert.deepEqual(Array.from(calls[0]!.args), [10, 20, 30]);
});

test("binary vault IPC unwraps rejected ShellError payloads into Error instances", async () => {
  const { binary } = fakeBinaryInvoke(async () => {
    throw { message: "No workspace folder is chosen yet.", code: "NO_ROOT" };
  });
  const shim = desktopShim(fakeCommands().cmds, fakeEvents().events, binary);
  await assert.rejects(
    () => shim.readVaultBytes("a.bin"),
    (e: unknown) =>
      e instanceof Error &&
      e.message === "No workspace folder is chosen yet." &&
      (e as { code?: string }).code === "NO_ROOT",
  );
  await assert.rejects(
    () => shim.writeVaultBytes("a.bin", new Uint8Array([1])),
    (e: unknown) =>
      e instanceof Error &&
      e.message === "No workspace folder is chosen yet." &&
      (e as { code?: string }).code === "NO_ROOT",
  );
});

test("listVaultFiles passes null when no path is given, and the path otherwise", async () => {
  const { cmds, calls } = fakeCommands();
  const shim = desktopShim(cmds, fakeEvents().events);
  await shim.listVaultFiles();
  await shim.listVaultFiles("x");
  assert.deepEqual(calls, [
    { cmd: "vaultList", args: [null] },
    { cmd: "vaultList", args: ["x"] },
  ]);
});

test("an error result rejects with the command's exact message", async () => {
  const { cmds } = fakeCommands({
    vaultRead: error("no read"),
    vaultCommit: error("no commit"),
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  // Thunks, so each promise exists only while its rejection is awaited.
  const calls = [() => shim.readVaultFile("a.md"), () => shim.commitVault()];
  const messages = ["no read", "no commit"];
  for (const [i, call] of calls.entries()) {
    await assert.rejects(
      call,
      (e: unknown) => e instanceof Error && e.message === messages[i],
    );
  }
});

test("reads started together go to the shell as one call, each answered on its own", async () => {
  const { cmds, calls } = fakeCommands({
    vaultReadMany: {
      status: "ok",
      data: [
        { text: "a", error: null },
        { text: null, error: null },
        { text: null, error: "Unsafe workspace path: ../c.md" },
      ],
    },
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  const got = await Promise.allSettled(["a.md", "b.md", "../c.md"].map((p) => shim.readVaultFile(p)));
  assert.deepEqual(calls, [{ cmd: "vaultReadMany", args: [["a.md", "b.md", "../c.md"]] }]);
  assert.deepEqual(got.slice(0, 2), [
    { status: "fulfilled", value: "a" },
    { status: "fulfilled", value: null },
  ]);
  assert.equal(got[2]?.status, "rejected");
  assert.equal((got[2] as PromiseRejectedResult).reason.message, "Unsafe workspace path: ../c.md");
});

test("a lone read keeps the single-file call; a failed batch rejects every read in it", async () => {
  const { cmds, calls } = fakeCommands({
    vaultRead: { status: "ok", data: "x" },
    vaultReadMany: error("No workspace folder is chosen yet."),
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.equal(await shim.readVaultFile("a.md"), "x");
  const got = await Promise.allSettled([shim.readVaultFile("a.md"), shim.readVaultFile("b.md")]);
  assert.deepEqual(calls.map((c) => c.cmd), ["vaultRead", "vaultReadMany"]);
  for (const r of got) {
    assert.equal(r.status, "rejected");
    assert.equal((r as PromiseRejectedResult).reason.message, "No workspace folder is chosen yet.");
  }
});

test("an error result with a code rejects with that code on the Error", async () => {
  const { cmds } = fakeCommands({
    embedTexts: { status: "error", error: { message: "gone", code: "NOT_LOADED" } },
    vaultRead: error("no read"),
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  await assert.rejects(
    async () => shim.embedTexts?.("a/b", ["x"], "query"),
    (e: unknown) => e instanceof Error && e.message === "gone" && (e as { code?: string }).code === "NOT_LOADED",
  );
  await assert.rejects(
    () => shim.readVaultFile("a.md"),
    (e: unknown) => e instanceof Error && !("code" in e),
  );
});

test("chooseVaultRoot answers the folder the shell adopted", async () => {
  const adopted = { path: "C:/notes", state: "empty" };
  const { cmds, calls } = fakeCommands({
    vaultChoose: { status: "ok", data: { root: adopted, warnings: [] } },
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.deepEqual(await shim.chooseVaultRoot(), adopted);
  assert.deepEqual(calls, [{ cmd: "vaultChoose", args: [] }]);
});

test("a pick's warnings ride on the folder it answers", async () => {
  const root = { path: "C:/notes", state: "empty" };
  const { cmds } = fakeCommands({
    vaultChoose: { status: "ok", data: { root, warnings: ["not watched"] } },
  });
  assert.deepEqual(await desktopShim(cmds, fakeEvents().events).chooseVaultRoot(), {
    ...root,
    warnings: ["not watched"],
  });
});

test("missing, retry and forget pass through to the shell", async () => {
  const root = { path: "D:/notes", state: "existing" };
  const { cmds, calls } = fakeCommands({
    vaultMissing: { status: "ok", data: "D:/notes" },
    vaultRetry: { status: "ok", data: { root, warnings: [] } },
    vaultForget: { status: "ok", data: { root: null, warnings: ["kept"] } },
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.equal(await shim.missingVaultRoot?.(), "D:/notes");
  assert.deepEqual(await shim.retryVaultRoot?.(), root);
  assert.deepEqual(await shim.forgetVaultRoot?.(), ["kept"]);
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["vaultMissing", "vaultRetry", "vaultForget"],
  );
});

test("chooseVaultRoot answers null when no folder is chosen", async () => {
  const { cmds } = fakeCommands({
    vaultChoose: { status: "ok", data: { root: null, warnings: [] } },
  });
  assert.equal(
    await desktopShim(cmds, fakeEvents().events).chooseVaultRoot(),
    null,
  );
});

test("chooseVaultRoot rejects with the shell's reason when the folder is refused", async () => {
  const { cmds } = fakeCommands({
    vaultChoose: error("That folder cannot be used."),
  });
  await assert.rejects(
    () => desktopShim(cmds, fakeEvents().events).chooseVaultRoot(),
    (e: unknown) =>
      e instanceof Error && e.message === "That folder cannot be used.",
  );
});

test("fetchImage gives an exact ArrayBuffer of the decoded bytes", async () => {
  const { cmds } = fakeCommands({
    fetchImage: {
      status: "ok",
      data: { bytes: "AQID", contentType: "image/png", url: "https://x/y.png" },
    },
  });
  const image = await desktopShim(cmds, fakeEvents().events).fetchImage(
    "https://x/y.png",
  );
  assert.ok(image.bytes instanceof ArrayBuffer);
  assert.equal(image.bytes.byteLength, 3);
  assert.deepEqual(new Uint8Array(image.bytes), new Uint8Array([1, 2, 3]));
  assert.equal(image.contentType, "image/png");
  assert.equal(image.url, "https://x/y.png");
});

test("reportAppLog returns undefined synchronously and sends detail null when missing", () => {
  const { cmds, calls } = fakeCommands();
  const result = desktopShim(cmds, fakeEvents().events).reportAppLog?.({
    level: "warn",
    source: "web",
    message: "hi",
  });
  assert.equal(result, undefined);
  assert.deepEqual(calls, [
    {
      cmd: "appLogReport",
      args: [{ level: "warn", source: "web", message: "hi", detail: null }],
    },
  ]);
});

test("reportAppLog does not throw or leave a rejection when the result is an error", async () => {
  const { cmds } = fakeCommands({ appLogReport: error("disk full") });
  desktopShim(cmds, fakeEvents().events).reportAppLog?.({
    level: "error",
    source: "web",
    message: "x",
    detail: "y",
  });
  await new Promise((resolve) => setImmediate(resolve));
});

test("reportAppLog does not leave a rejection when the promise rejects", async () => {
  const { cmds } = fakeCommands({
    appLogReport: () => Promise.reject(new Error("ipc down")),
  });
  desktopShim(cmds, fakeEvents().events).reportAppLog?.({
    level: "error",
    source: "web",
    message: "x",
  });
  await new Promise((resolve) => setImmediate(resolve));
});

test("drainSdkInbox passes the rows through and answers the acked ids and skips", async () => {
  const { cmds, calls } = fakeCommands({
    sdkInboxDrain: { status: "ok", data: { batches: 2, acked: [4], duplicates: 0, skipped: ["5: bad"] } },
  });
  const reply = await desktopShim(cmds, fakeEvents().events).drainSdkInbox?.([{ id: 4 }, { id: 5 }]);
  assert.deepEqual(reply, { acked: [4], skipped: ["5: bad"] });
  assert.deepEqual(calls, [{ cmd: "sdkInboxDrain", args: [[{ id: 4 }, { id: 5 }]] }]);
});

test("writeVaultFile, removeVaultFile, renameVaultFile, writePreference, writeSecret and clearSecret resolve to undefined", async () => {
  const { cmds, calls } = fakeCommands();
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.equal(await shim.writeVaultFile("a.md", "x"), undefined);
  assert.equal(await shim.removeVaultFile("a.md"), undefined);
  assert.equal(await shim.renameVaultFile?.("a.md", "b.md"), undefined);
  assert.equal(await shim.trashVaultFile?.("b.md"), undefined);
  assert.equal(await shim.writePreference("vault-git", true), undefined);
  assert.equal(await shim.writeSecret("git-sync-token", "t"), undefined);
  assert.equal(await shim.clearSecret("git-sync-token"), undefined);
  assert.deepEqual(
    calls.map((c) => c.cmd),
    [
      "vaultWrite",
      "vaultRemove",
      "vaultRename",
      "fileDelete",
      "preferenceWrite",
      "secretWrite",
      "secretClear",
    ],
  );
});

test("writeVaultFileIf passes the expected text and answers whether it wrote", async () => {
  const { cmds, calls } = fakeCommands({ vaultWriteIf: { status: "ok", data: false } });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.equal(await shim.writeVaultFileIf?.("a.md", "x", null), false);
  assert.deepEqual(calls, [{ cmd: "vaultWriteIf", args: ["a.md", "x", null] }]);
});

test("readSecret passes the name", async () => {
  const { cmds, calls } = fakeCommands({
    secretRead: { status: "ok", data: "tok" },
  });
  assert.equal(
    await desktopShim(cmds, fakeEvents().events).readSecret("git-sync-token"),
    "tok",
  );
  assert.deepEqual(calls, [{ cmd: "secretRead", args: ["git-sync-token"] }]);
});

test("vaultLog passes the limit", async () => {
  const { cmds, calls } = fakeCommands();
  await desktopShim(cmds, fakeEvents().events).vaultLog(5);
  assert.deepEqual(calls, [{ cmd: "vaultLog", args: [5] }]);
});

test("vaultSync passes the action", async () => {
  const { cmds, calls } = fakeCommands();
  await desktopShim(cmds, fakeEvents().events).vaultSync?.("pull");
  assert.deepEqual(calls, [{ cmd: "vaultSync", args: ["pull"] }]);
});

test("onVaultChange listens to vault-changed and passes string paths on", () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents();
  const seen: string[][] = [];
  desktopShim(cmds, fake.events).onVaultChange((paths) => seen.push(paths));
  assert.deepEqual(
    fake.listens.map((l) => l.event),
    ["vault-changed"],
  );
  fake.listens[0]!.handler(["a.md", "b/c.md"]);
  assert.deepEqual(seen, [["a.md", "b/c.md"]]);
});

test("onVaultWatchLost listens to vault-watch-lost and passes the reason on", async () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents();
  const seen: string[] = [];
  const stop = desktopShim(cmds, fake.events).onVaultWatchLost?.((reason) => seen.push(reason));
  assert.deepEqual(
    fake.listens.map((l) => l.event),
    ["vault-watch-lost"],
  );
  fake.listens[0]!.handler("gone");
  fake.listens[0]!.handler(3);
  await new Promise((resolve) => setImmediate(resolve));
  stop?.();
  fake.listens[0]!.handler("late");
  assert.deepEqual(seen, ["gone"]);
});

test("the one-click update commands pass the status through without a Result wrapper", async () => {
  const status = { phase: "available", current: "0.9.1", version: "0.9.2", percent: null, error: null, notes: "- Faster sync" };
  const plain = (value: unknown) => async () => value as Reply;
  const { cmds, calls } = fakeCommands({
    appUpdateStatus: plain(status),
    appUpdateCheck: plain({ ...status, phase: "upToDate", version: null }),
    appUpdateInstall: plain({ ...status, phase: "installing" }),
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.deepEqual(await shim.appUpdateStatus?.(), status);
  assert.equal((await shim.appUpdateCheck?.())?.phase, "upToDate");
  assert.equal((await shim.appUpdateInstall?.())?.phase, "installing");
  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["appUpdateStatus", "appUpdateCheck", "appUpdateInstall"],
  );
});

test("onAppUpdate listens to app-update, passes statuses on, and stops once", async () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents();
  const seen: string[] = [];
  const stop = desktopShim(cmds, fake.events).onAppUpdate?.((s) => seen.push(s.phase));
  assert.deepEqual(fake.listens.map((l) => l.event), ["app-update"]);
  fake.listens[0]!.handler({ phase: "downloading", current: "0.9.1", version: "0.9.2", percent: 10, error: null });
  fake.listens[0]!.handler("junk");
  fake.listens[0]!.handler(null);
  await new Promise((resolve) => setImmediate(resolve));
  stop?.();
  stop?.();
  fake.listens[0]!.handler({ phase: "failed" });
  assert.deepEqual(seen, ["downloading"]);
  assert.equal(fake.unlistenCount(), 1);
});

test("onVaultChange drops non-string items and skips an empty batch", () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents();
  const seen: string[][] = [];
  desktopShim(cmds, fake.events).onVaultChange((paths) => seen.push(paths));
  const handler = fake.listens[0]!.handler;
  handler(["a.md", 3, null]);
  handler([1]);
  handler("x");
  assert.deepEqual(seen, [["a.md"]]);
});

test("stopping onVaultChange calls the unlisten once", async () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents();
  const stop = desktopShim(cmds, fake.events).onVaultChange(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  stop();
  stop();
  assert.equal(fake.unlistenCount(), 1);
});

test("stopping before listen resolves unlistens on arrival and never calls back", async () => {
  const { cmds } = fakeCommands();
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fake = fakeEvents(() => gate);
  const seen: string[][] = [];
  const stop = desktopShim(cmds, fake.events).onVaultChange((paths) =>
    seen.push(paths),
  );
  stop();
  open();
  await new Promise((resolve) => setImmediate(resolve));
  fake.listens[0]!.handler(["a.md"]);
  assert.deepEqual(seen, []);
  assert.equal(fake.unlistenCount(), 1);
});

test("a rejected listen leaves onVaultChange harmless", async () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents(() => Promise.reject(new Error("no event bus")));
  const stop = desktopShim(cmds, fake.events).onVaultChange(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotThrow(() => stop());
  assert.equal(fake.unlistenCount(), 0);
});

test("signInListening passes the shell's answer and counts an error as listening", async () => {
  const taken = fakeCommands({ signInListening: { status: "ok", data: false } });
  assert.equal(await desktopShim(taken.cmds, fakeEvents().events).signInListening?.(), false);
  assert.deepEqual(taken.calls.map((c) => c.cmd), ["signInListening"]);
  const failed = fakeCommands({ signInListening: error("gone") });
  assert.equal(await desktopShim(failed.cmds, fakeEvents().events).signInListening?.(), true);
});

test("inkAvailable answers false when the shell errors", async () => {
  const { cmds } = fakeCommands({ inkAvailable: error("no helper") });
  assert.equal(
    await desktopShim(cmds, fakeEvents().events).inkAvailable(),
    false,
  );
});

test("inkHapticsAvailable answers false when the shell errors", async () => {
  const { cmds } = fakeCommands({ inkHapticsAvailable: error("no api") });
  assert.equal(
    await desktopShim(cmds, fakeEvents().events).inkHapticsAvailable(),
    false,
  );
});

test("inkRecognise sends null for a missing vocabulary and lang", async () => {
  const { cmds, calls } = fakeCommands({
    inkRecognise: {
      status: "ok",
      data: { engine: "os", lines: [], ms: 3 },
    },
  });
  await desktopShim(cmds, fakeEvents().events).inkRecognise({
    lines: [{ strokes: [[1, 2, 0.5]] }],
  });
  assert.deepEqual(calls, [
    {
      cmd: "inkRecognise",
      args: [
        { lines: [{ strokes: [[1, 2, 0.5]] }], vocabulary: null, lang: null },
      ],
    },
  ]);
});

test("inkRecognise reads a null confidence and time as 0 and keeps the rest", async () => {
  const words = [{ candidates: ["hi"], known: [true], join: null }];
  const { cmds } = fakeCommands({
    inkRecognise: {
      status: "ok",
      data: {
        engine: "windows-ink@1",
        ms: null,
        lines: [
          { text: "hi", confidence: null, alternatives: ["ho"], words },
          { text: "yo", confidence: 0.5, alternatives: [], words: [] },
        ],
      },
    },
  });
  const result = await desktopShim(cmds, fakeEvents().events).inkRecognise({
    lines: [{ strokes: [[1, 2, 0]] }, { strokes: [[3, 4, 0]] }],
  });
  assert.deepEqual(result, {
    engine: "windows-ink@1",
    ms: 0,
    lines: [
      { text: "hi", confidence: 0, alternatives: ["ho"], words },
      { text: "yo", confidence: 0.5, alternatives: [], words: [] },
    ],
  });
});

test("inkRecognise rejects with the shell's message", async () => {
  const { cmds } = fakeCommands({ inkRecognise: error("helper crashed") });
  await assert.rejects(
    () =>
      desktopShim(cmds, fakeEvents().events).inkRecognise({
        lines: [{ strokes: [] }],
      }),
    (e: unknown) => e instanceof Error && e.message === "helper crashed",
  );
});

test("inkHaptics swallows a failure", async () => {
  const { cmds } = fakeCommands({
    inkHaptics: () => Promise.reject(new Error("ipc down")),
  });
  const result = desktopShim(cmds, fakeEvents().events).inkHaptics({
    type: "stop",
  });
  assert.equal(result, undefined);
  await new Promise((resolve) => setImmediate(resolve));
});

test("mattermostPost sends only the four post fields", async () => {
  const { cmds, calls } = fakeCommands({
    mattermostPost: { status: "ok", data: { status: 201, body: "" } },
  });
  const req = {
    serverUrl: "https://mm.example",
    token: "t",
    channelId: "c",
    message: "hi",
    extra: "page-only",
  };
  await desktopShim(cmds, fakeEvents().events).mattermostPost?.(req);
  assert.equal(calls.length, 1);
  const [sent] = calls[0]!.args as [Record<string, unknown>];
  assert.deepEqual(Object.keys(sent!).sort(), [
    "channelId",
    "message",
    "serverUrl",
    "token",
  ]);
});

test("overleafSync maps each action to positional arguments", async () => {
  const { cmds, calls } = fakeCommands({
    overleafSync: { status: "ok", data: { links: [], hasToken: false } },
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  await shim.overleafSync?.({ action: "list" });
  await shim.overleafSync?.({ action: "link", projectId: "p1", folder: "f" });
  await shim.overleafSync?.({ action: "link", projectId: "p2" });
  await shim.overleafSync?.({ action: "pull", projectId: "p1" });
  assert.deepEqual(calls, [
    { cmd: "overleafSync", args: ["list", null, null] },
    { cmd: "overleafSync", args: ["link", "p1", "f"] },
    { cmd: "overleafSync", args: ["link", "p2", null] },
    { cmd: "overleafSync", args: ["pull", "p1", null] },
  ]);
});

test("readOverleafProject returns the shell's source", async () => {
  const source = {
    projectId: "p1",
    entryFile: "main.tex",
    files: [{ path: "main.tex", content: "x" }],
    overleafUrl: "https://www.overleaf.com/project/p1",
  };
  const { cmds, calls } = fakeCommands({
    overleafRead: { status: "ok", data: source },
  });
  const result = await desktopShim(cmds, fakeEvents().events).readOverleafProject(
    "p1",
    "main.tex",
  );
  assert.deepEqual(result, source);
  assert.deepEqual(calls, [
    { cmd: "overleafRead", args: ["p1", "main.tex"] },
  ]);
});

test("local API members send their channel and args and return the unwrapped value", async () => {
  const state = { enabled: true, tokens: [] };
  const { cmds, calls } = fakeCommands({
    localApiCall: { status: "ok", data: state },
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.deepEqual(await shim.localApiState(), state);
  assert.deepEqual(await shim.setLocalApi(true), state);
  assert.deepEqual(
    await shim.createLocalApiToken({ permissions: [], expiresAt: null }),
    state,
  );
  assert.deepEqual(await shim.revokeLocalApiToken("t1"), state);
  assert.deepEqual(await shim.connectMcp?.(), state);
  assert.deepEqual(await shim.disconnectMcp?.(), state);
  assert.equal(await shim.openMcpClient?.("cursor"), undefined);
  assert.deepEqual(calls, [
    { cmd: "localApiCall", args: ["weaveforge:local-api-state", []] },
    { cmd: "localApiCall", args: ["weaveforge:local-api-set", [true]] },
    {
      cmd: "localApiCall",
      args: [
        "weaveforge:local-api-token-create",
        [{ permissions: [], expiresAt: null }],
      ],
    },
    { cmd: "localApiCall", args: ["weaveforge:local-api-token-revoke", ["t1"]] },
    { cmd: "localApiCall", args: ["weaveforge:mcp-connect", []] },
    { cmd: "localApiCall", args: ["weaveforge:mcp-disconnect", []] },
    { cmd: "localApiCall", args: ["weaveforge:mcp-open-client", ["cursor"]] },
  ]);
});

test("a local API error result rejects with the shell's message", async () => {
  const { cmds } = fakeCommands({
    localApiCall: error("m"),
  });
  await assert.rejects(
    () => desktopShim(cmds, fakeEvents().events).localApiState(),
    (e: unknown) => e instanceof Error && e.message === "m",
  );
});

test("onSemanticRank ranks the candidates and answers the order on its own channel", async () => {
  const { cmds, calls } = fakeCommands();
  const fake = fakeEvents();
  const seen: [string, string[]][] = [];
  desktopShim(cmds, fake.events).onSemanticRank((query, candidates) => {
    seen.push([query, candidates]);
    return [...candidates].reverse();
  });
  assert.deepEqual(
    fake.listens.map((l) => l.event),
    ["semanticRank"],
  );
  fake.listens[0]!.handler([7, "q", ["a", "b"]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen, [["q", ["a", "b"]]]);
  assert.deepEqual(calls, [
    { cmd: "localApiCall", args: ["weaveforge:semantic-ranked", [7, ["b", "a"]]] },
  ]);
});

test("onSemanticRank answers the reason when the callback throws", async () => {
  const { cmds, calls } = fakeCommands();
  const fake = fakeEvents();
  desktopShim(cmds, fake.events).onSemanticRank(() => {
    throw new Error("boom");
  });
  fake.listens[0]!.handler([7, "q", ["a"]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    { cmd: "localApiCall", args: ["weaveforge:semantic-ranked", [7, null, "boom"]] },
  ]);
});

test("onSemanticRank answers a string rejection as its text", async () => {
  const { cmds, calls } = fakeCommands();
  const fake = fakeEvents();
  desktopShim(cmds, fake.events).onSemanticRank(() => Promise.reject("slow down"));
  fake.listens[0]!.handler([7, "q", ["a"]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    {
      cmd: "localApiCall",
      args: ["weaveforge:semantic-ranked", [7, null, "slow down"]],
    },
  ]);
});

test("onSemanticRank ignores a payload that is not [number, string, string[]]", async () => {
  const { cmds, calls } = fakeCommands();
  const fake = fakeEvents();
  let called = 0;
  desktopShim(cmds, fake.events).onSemanticRank(() => {
    called += 1;
    return [];
  });
  const handler = fake.listens[0]!.handler;
  handler(null);
  handler([1, "q"]);
  handler(["1", "q", []]);
  handler([1, "q", [2]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(called, 0);
  assert.deepEqual(calls, []);
});

test("stopping onSemanticRank before listen resolves unlistens on arrival and never calls back", async () => {
  const { cmds, calls } = fakeCommands();
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const fake = fakeEvents(() => gate);
  let called = 0;
  const stop = desktopShim(cmds, fake.events).onSemanticRank(() => {
    called += 1;
    return [];
  });
  stop();
  open();
  await new Promise((resolve) => setImmediate(resolve));
  fake.listens[0]!.handler([7, "q", ["a"]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(called, 0);
  assert.deepEqual(calls, []);
  assert.equal(fake.unlistenCount(), 1);
});

test("stopping onSemanticRank ignores later events", async () => {
  const { cmds, calls } = fakeCommands();
  const fake = fakeEvents();
  let called = 0;
  const stop = desktopShim(cmds, fake.events).onSemanticRank(() => {
    called += 1;
    return [];
  });
  await new Promise((resolve) => setImmediate(resolve));
  stop();
  fake.listens[0]!.handler([7, "q", ["a"]]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(called, 0);
  assert.deepEqual(calls, []);
  assert.equal(fake.unlistenCount(), 1);
});

test("a failing semantic-ranked answer is logged, not left unhandled", async () => {
  const { cmds } = fakeCommands({
    localApiCall: () => Promise.reject(new Error("ipc down")),
  });
  const fake = fakeEvents();
  desktopShim(cmds, fake.events).onSemanticRank(() => ["a"]);
  const warn = console.warn;
  const warned: unknown[] = [];
  console.warn = (...args: unknown[]) => {
    warned.push(args);
  };
  try {
    fake.listens[0]!.handler([7, "q", ["a"]]);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    console.warn = warn;
  }
  assert.equal(warned.length, 1);
});

test("embedLoad passes the model and answers the dimensions", async () => {
  const { cmds, calls } = fakeCommands({
    embedLoad: { status: "ok", data: { dimensions: 384 } },
  });
  const result = await desktopShim(cmds, fakeEvents().events).embedLoad!("m");
  assert.deepEqual(result, { dimensions: 384 });
  assert.deepEqual(calls, [{ cmd: "embedLoad", args: ["m"] }]);
});

test("embedLoad rejects with the shell's message", async () => {
  const { cmds } = fakeCommands({ embedLoad: error("no model") });
  await assert.rejects(
    () => desktopShim(cmds, fakeEvents().events).embedLoad!("m"),
    (e: unknown) => e instanceof Error && e.message === "no model",
  );
});

test("embedTexts passes the model, texts and kind and answers the rows", async () => {
  const { cmds, calls } = fakeCommands({
    embedTexts: { status: "ok", data: [[0.6, 0.8]] },
  });
  const rows = await desktopShim(cmds, fakeEvents().events).embedTexts!(
    "m",
    ["hello"],
    "query",
  );
  assert.deepEqual(rows, [[0.6, 0.8]]);
  assert.deepEqual(calls, [
    { cmd: "embedTexts", args: ["m", ["hello"], "query"] },
  ]);
});

test("embedTexts rejects with the shell's message when the model was dropped", async () => {
  const { cmds } = fakeCommands({ embedTexts: error("The model is not loaded.") });
  await assert.rejects(
    desktopShim(cmds, fakeEvents().events).embedTexts!("m", ["a"], "query"),
    (e: unknown) => e instanceof Error && e.message === "The model is not loaded.",
  );
});

test("embedTexts rejects a row holding a value that is not a number", async () => {
  const { cmds } = fakeCommands({
    embedTexts: { status: "ok", data: [[0.6, 0.8], [0.1, null]] },
  });
  await assert.rejects(
    desktopShim(cmds, fakeEvents().events).embedTexts!("m", ["a", "b"], "passage"),
    (e: unknown) =>
      e instanceof Error && e.message === "the model returned a value that is not a number",
  );
});

test("embedUnload passes the model and resolves to nothing", async () => {
  const { cmds, calls } = fakeCommands();
  assert.equal(await desktopShim(cmds, fakeEvents().events).embedUnload!("m"), undefined);
  assert.deepEqual(calls, [{ cmd: "embedUnload", args: ["m"] }]);
});

test("embedUnload rejects with the shell's message", async () => {
  const { cmds } = fakeCommands({
    embedUnload: { status: "error", error: { message: "boom" } },
  });
  await assert.rejects(desktopShim(cmds, fakeEvents().events).embedUnload!("m"), {
    message: "boom",
  });
});

test("onEmbedProgress forwards loaded, total and model, and stops on unsubscribe", async () => {
  const { cmds } = fakeCommands();
  const fake = fakeEvents();
  const seen: [number, number, string][] = [];
  const stop = desktopShim(cmds, fake.events).onEmbedProgress!((loaded, total, model) =>
    seen.push([loaded, total, model]),
  );
  assert.deepEqual(
    fake.listens.map((l) => l.event),
    ["embedProgress"],
  );
  await new Promise((resolve) => setImmediate(resolve));
  fake.listens[0]!.handler({ loaded: 1, total: 4 });
  fake.listens[0]!.handler({ model: 7, loaded: 1, total: 4 });
  fake.listens[0]!.handler({ model: "m", loaded: 1, total: 4 });
  stop();
  stop();
  fake.listens[0]!.handler({ model: "m", loaded: 2, total: 4 });
  assert.deepEqual(seen, [[1, 4, "m"]]);
  assert.equal(fake.unlistenCount(), 1);
});

test("planWidgetState and setPlanWidget answer the widget state", async () => {
  const state = { supported: true, enabled: true };
  const { cmds, calls } = fakeCommands({
    planWidgetState: { status: "ok", data: state },
    planWidgetSet: { status: "ok", data: state },
  });
  const shim = desktopShim(cmds, fakeEvents().events);
  assert.deepEqual(await shim.planWidgetState?.(), state);
  assert.deepEqual(await shim.setPlanWidget?.(true), state);
  assert.deepEqual(calls, [
    { cmd: "planWidgetState", args: [] },
    { cmd: "planWidgetSet", args: [true] },
  ]);
});

test("setPlanWidget throws the shell's message", async () => {
  const { cmds } = fakeCommands({ planWidgetSet: error("no widget") });
  await assert.rejects(
    async () => desktopShim(cmds, fakeEvents().events).setPlanWidget?.(true),
    /no widget/,
  );
});

test("setPlanWidgetTheme returns undefined synchronously and swallows failures", async () => {
  const { cmds, calls } = fakeCommands({
    planWidgetTheme: () => Promise.reject(new Error("ipc down")),
  });
  const result = desktopShim(cmds, fakeEvents().events).setPlanWidgetTheme?.({ bg: "#000000" });
  assert.equal(result, undefined);
  assert.deepEqual(calls, [{ cmd: "planWidgetTheme", args: [{ bg: "#000000" }] }]);
  await new Promise((resolve) => setImmediate(resolve));
});

test("storageUsage returns the areas and clearStorage sends the id", async () => {
  const areas = [
    { id: "models", bytes: 12, files: 1, limit: 4096 },
    { id: "log", bytes: 3, files: 1, limit: null },
  ];
  const ok = fakeCommands({ appStorageUsage: { status: "ok", data: areas } });
  const shim = desktopShim(ok.cmds, fakeEvents().events);
  assert.deepEqual(await shim.storageUsage?.(), areas);
  assert.equal(await shim.clearStorage?.("models"), undefined);
  assert.deepEqual(ok.calls, [
    { cmd: "appStorageUsage", args: [] },
    { cmd: "appStorageClear", args: ["models"] },
  ]);
  const bad = fakeCommands({ appStorageClear: error("Some files could not be deleted.") });
  await assert.rejects(
    async () => desktopShim(bad.cmds, fakeEvents().events).clearStorage?.("log"),
    /could not be deleted/,
  );
});

test("deleteLocalArtifacts sends the experiment id and throws the shell's message", async () => {
  const ok = fakeCommands();
  assert.equal(await desktopShim(ok.cmds, fakeEvents().events).deleteLocalArtifacts?.("exp-1"), undefined);
  assert.deepEqual(ok.calls, [{ cmd: "localArtifactsDelete", args: ["exp-1"] }]);
  const bad = fakeCommands({ localArtifactsDelete: error("Unsafe artifact path.") });
  await assert.rejects(
    async () => desktopShim(bad.cmds, fakeEvents().events).deleteLocalArtifacts?.(".."),
    /Unsafe artifact path/,
  );
});

test("revealAppLog resolves to undefined and throws the shell's message", async () => {
  const ok = fakeCommands();
  assert.equal(await desktopShim(ok.cmds, fakeEvents().events).revealAppLog?.(), undefined);
  assert.deepEqual(ok.calls, [{ cmd: "appLogReveal", args: [] }]);
  const bad = fakeCommands({ appLogReveal: error("Could not show the log file.") });
  await assert.rejects(
    async () => desktopShim(bad.cmds, fakeEvents().events).revealAppLog?.(),
    /Could not show the log file/,
  );
});
