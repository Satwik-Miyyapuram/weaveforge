import type {
  DesktopAppLog,
  DesktopBridge,
  DesktopCommit,
  DesktopCommitResult,
  DesktopGithubCode,
  DesktopGithubConnected,
  DesktopInkHaptics,
  DesktopInkResult,
  DesktopLocalApi,
  DesktopOverleafSource,
  DesktopPlanWidget,
  DesktopPreferenceName,
  DesktopPreferenceValue,
  DesktopSecretName,
  DesktopStorageArea,
  DesktopUpdate,
  DesktopVaultEntry,
  DesktopVaultRoot,
  DesktopVaultSync,
  DesktopWorkspaceSetup,
  DesktopZoteroReply,
} from "@/lib/desktop/desktop-bridge";
import { fromBase64, toBase64, unwrap } from "./bridge";
import { invoke, type InvokeArgs, type InvokeOptions } from "./tauri-core";
import type {
  AppUpdateStatus,
  AppUpdateStatus_Serialize,
  commands,
} from "./bindings";

/** Compiles only while the generated commands still fit what this shim expects. */
export type GeneratedCommandsFit = typeof commands extends DesktopCommands
  ? true
  : never;
const generatedCommandsFit: GeneratedCommandsFit = true;
void generatedCommandsFit;

type Result<T> =
  { status: "ok"; data: T } | { status: "error"; error: { message: string } };

/** A recognise answer as it crosses the bridge: Rust floats arrive as null when not finite. */
type WireInkResult = Omit<DesktopInkResult, "lines" | "ms"> & {
  ms: number | null;
  lines: (Omit<DesktopInkResult["lines"][number], "confidence"> & {
    confidence: number | null;
  })[];
};

/** The page's recognise answer; a missing confidence or time reads as 0. */
function toInkResult(wire: WireInkResult): DesktopInkResult {
  return {
    ...wire,
    ms: wire.ms ?? 0,
    lines: wire.lines.map((line) => ({
      ...line,
      confidence: line.confidence ?? 0,
    })),
  };
}

/** What a folder pick, retry or disconnect did; warnings do not undo it. */
interface VaultChoice {
  root: DesktopVaultRoot | null;
  warnings: string[];
}

/** The folder a choice left in use, carrying its warnings for the page to show. */
function choiceRoot(choice: VaultChoice): DesktopVaultRoot | null {
  if (!choice.root) return null;
  return choice.warnings.length > 0
    ? { ...choice.root, warnings: choice.warnings }
    : choice.root;
}

/** The generated commands this part of the shim calls (names as tauri-specta camelCases them). */
export interface DesktopCommands {
  vaultRoot(): Promise<Result<DesktopVaultRoot | null>>;
  vaultChoose(): Promise<Result<VaultChoice>>;
  vaultMissing(): Promise<Result<string | null>>;
  vaultRetry(): Promise<Result<VaultChoice>>;
  vaultForget(): Promise<Result<VaultChoice>>;
  workspaceSetup(): Promise<Result<DesktopWorkspaceSetup>>;
  workspaceSkip(): Promise<Result<VaultChoice>>;
  vaultRead(path: string): Promise<Result<string | null>>;
  vaultReadMany(paths: string[]): Promise<Result<{ text: string | null; error: string | null }[]>>;
  vaultWrite(path: string, contents: string): Promise<Result<null>>;
  vaultWriteIf(path: string, contents: string, expected: string | null): Promise<Result<boolean>>;
  vaultList(path: string | null): Promise<Result<DesktopVaultEntry[]>>;
  vaultStat(path: string): Promise<Result<DesktopVaultEntry | null>>;
  vaultRemove(path: string): Promise<Result<null>>;
  vaultRename(from: string, to: string): Promise<Result<null>>;
  vaultRenameNew(from: string, to: string): Promise<Result<boolean>>;
  watcherRescan(scope: string): Promise<Result<{ batches: number }>>;
  fileDelete(path: string): Promise<Result<{ trashedTo: string }>>;
  sdkInboxDrain(rows: unknown[]): Promise<Result<{ acked: unknown; skipped: string[] }>>;
  localFileRead(bucket: string, path: string): Promise<Result<string | null>>; // base64
  localFileWrite(
    bucket: string,
    path: string,
    bytes: string, // base64
  ): Promise<Result<null>>;
  localFileRemove(bucket: string, path: string): Promise<Result<null>>;
  vaultCommit(): Promise<Result<DesktopCommitResult>>;
  vaultLog(limit: number | null): Promise<Result<DesktopCommit[]>>;
  vaultFileLog(path: string, limit: number | null): Promise<Result<DesktopCommit[]>>;
  vaultReadAt(oid: string, path: string): Promise<Result<string | null>>;
  vaultSync(action: string): Promise<Result<DesktopVaultSync>>;
  githubConnectStart(): Promise<Result<DesktopGithubCode>>;
  githubConnectFinish(name: string | null): Promise<Result<DesktopGithubConnected>>;
  githubConnectCancel(): Promise<Result<null>>;
  fetchTitle(url: string): Promise<Result<{ title: string; url: string }>>;
  fetchImage(
    url: string,
  ): Promise<Result<{ bytes: string; contentType: string; url: string }>>;
  zoteroLocal(url: string): Promise<Result<DesktopZoteroReply>>;
  updateCheck(): Promise<Result<DesktopUpdate | null>>;
  // One-click updates answer with the status itself, not a Result: they never throw.
  appUpdateStatus(): Promise<AppUpdateStatus_Serialize>;
  appUpdateCheck(): Promise<AppUpdateStatus_Serialize>;
  appUpdateInstall(): Promise<AppUpdateStatus_Serialize>;
  signInListening(): Promise<Result<boolean>>;
  appLogReport(report: {
    level: string;
    source: string | null;
    message: string;
    detail: string | null;
  }): Promise<Result<null>>;
  appLogRead(): Promise<Result<DesktopAppLog>>;
  appLogReveal(): Promise<Result<null>>;
  /** Sizes are `f64` in Rust, so the generated type allows `null` (NaN); never sent in practice. */
  appStorageUsage(): Promise<
    Result<{ id: string; bytes: number | null; files: number | null; limit: number | null }[]>
  >;
  appStorageClear(id: string): Promise<Result<null>>;
  localArtifactsDelete(experimentId: string): Promise<Result<null>>;
  preferenceWrite(
    name: DesktopPreferenceName,
    value: DesktopPreferenceValue,
  ): Promise<Result<null>>;
  secretRead(name: DesktopSecretName): Promise<Result<string | null>>;
  secretWrite(name: DesktopSecretName, value: string): Promise<Result<null>>;
  secretClear(name: DesktopSecretName): Promise<Result<null>>;
  planWidgetState(): Promise<Result<DesktopPlanWidget>>;
  planWidgetSet(on: boolean): Promise<Result<DesktopPlanWidget>>;
  pickFolder(): Promise<Result<string | null>>;
  planWidgetData(): Promise<Result<unknown>>;
  planWidgetTheme(palette: unknown): Promise<Result<null>>;
  overleafRead(
    projectId: string,
    entryFile: string,
  ): Promise<Result<DesktopOverleafSource>>;
  overleafSync(
    action: string,
    projectId: string | null,
    folder: string | null,
  ): Promise<
    Result<{ links: { projectId: string; folder: string }[]; hasToken: boolean }>
  >;
  mattermostSignIn(serverUrl: string): Promise<Result<string | null>>;
  overleafSignIn(): Promise<Result<string | null>>;
  mattermostPost(post: {
    serverUrl: string;
    token: string;
    channelId: string;
    message: string;
  }): Promise<Result<{ status: number; body: string }>>;
  inkAvailable(): Promise<Result<boolean>>;
  inkRecognise(request: {
    lines: { strokes: number[][] }[];
    vocabulary: string[] | null;
    lang: string | null;
  }): Promise<Result<WireInkResult>>;
  inkHapticsAvailable(): Promise<Result<boolean>>;
  inkHaptics(message: DesktopInkHaptics): Promise<Result<null>>;
  localApiCall(channel: string, args: unknown[]): Promise<Result<unknown>>;
  embedLoad(model: string): Promise<Result<{ dimensions: number }>>;
  embedTexts(
    model: string,
    texts: string[],
    kind: "passage" | "query",
  ): Promise<Result<(number | null)[][]>>;
  embedUnload(model: string): Promise<Result<null>>;
  // Rust sends a non-finite float as null.
  modelDownloads(): Promise<Result<{ file: string; done: number | null; total: number | null }[]>>;
  cancelModelDownloads(): Promise<Result<null>>;
}

/** One model file downloading now; sizes in bytes. */
export type ModelDownload = { file: string; done: number; total: number | null };

/** Vector rows with every value a number; Rust sends a non-finite float as null. */
function finiteRows(rows: (number | null)[][]): number[][] {
  return rows.map((row) =>
    row.map((value) => {
      if (value === null) {
        throw new Error("the model returned a value that is not a number");
      }
      return value;
    }),
  );
}

/** Subscribes to a shell event; resolves to the way to stop listening. */
export interface DesktopEvents {
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
}

/** The event the shell emits with folder-relative paths changed by other programs. */
export const VAULT_CHANGED_EVENT = "vault-changed";

/** The event the shell emits, with the reason, when the folder watch stops seeing changes. */
export const VAULT_WATCH_LOST_EVENT = "vault-watch-lost";

/** The event the shell emits when the OS dropped folder events; a rescan re-reports every file. */
export const VAULT_WATCH_OVERFLOW_EVENT = "vault-watch-overflow";

/** The event the shell emits with the whole update status each time it changes. */
export const APP_UPDATE_EVENT = "app-update";

/** Whether an `app-update` payload is a status (it carries a phase), so the page never reads junk. */
function isAppUpdatePayload(payload: unknown): payload is AppUpdateStatus {
  return typeof payload === "object" && payload !== null && typeof (payload as { phase?: unknown }).phase === "string";
}

/** The status with every optional field present (null when absent), the shape the page reads. */
function toDesktopAppUpdate(status: AppUpdateStatus): AppUpdateStatus_Serialize {
  return {
    phase: status.phase,
    current: status.current,
    version: status.version ?? null,
    percent: status.percent ?? null,
    error: status.error ?? null,
    notes: status.notes ?? null,
  };
}

/** The event the sidecar emits to ask for a semantic ranking: [id, query, candidates]. */
export const SEMANTIC_RANK_EVENT = "semanticRank";

/** The event the shell emits with `{ model, loaded, total }` while `embedLoad` fetches model files. */
export const EMBED_PROGRESS_EVENT = "embedProgress";

/** The Electron-era handler channels `local_api_call` forwards to (literals, as in apps/shell/sidecar/src/channels.ts). */
export const LOCAL_API = {
  state: "weaveforge:local-api-state",
  set: "weaveforge:local-api-set",
  tokenCreate: "weaveforge:local-api-token-create",
  tokenRevoke: "weaveforge:local-api-token-revoke",
  mcpConnect: "weaveforge:mcp-connect",
  mcpDisconnect: "weaveforge:mcp-disconnect",
  mcpOpenClient: "weaveforge:mcp-open-client",
  semanticRanked: "weaveforge:semantic-ranked",
} as const;

/** Whether a `semanticRank` payload has the id, query and string candidates it should. */
function isSemanticRankPayload(
  payload: unknown,
): payload is [number, string, string[]] {
  return (
    Array.isArray(payload) &&
    typeof payload[0] === "number" &&
    typeof payload[1] === "string" &&
    Array.isArray(payload[2]) &&
    payload[2].every((c) => typeof c === "string")
  );
}

/** Whether an `embedProgress` payload has a string `model` and numeric `loaded` and `total`. */
function isEmbedProgressPayload(
  payload: unknown,
): payload is { model: string; loaded: number; total: number } {
  return (
    typeof payload === "object" &&
    payload !== null &&
    typeof (payload as { model?: unknown }).model === "string" &&
    typeof (payload as { loaded?: unknown }).loaded === "number" &&
    typeof (payload as { total?: unknown }).total === "number"
  );
}

/** The desktop members this shim provides, as `window.weaveforge` expects them. */
export type DesktopShim = Pick<
  DesktopBridge,
  | "onVaultChange"
  | "onVaultWatchLost"
  | "localApiState"
  | "setLocalApi"
  | "createLocalApiToken"
  | "revokeLocalApiToken"
  | "connectMcp"
  | "disconnectMcp"
  | "openMcpClient"
  | "onSemanticRank"
  | "embedLoad"
  | "embedTexts"
  | "embedUnload"
  | "modelDownloads"
  | "cancelModelDownloads"
  | "onEmbedProgress"
  | "inkAvailable"
  | "inkHapticsAvailable"
  | "inkRecognise"
  | "inkHaptics"
  | "mattermostSignIn"
  | "overleafSignIn"
  | "mattermostPost"
  | "readOverleafProject"
  | "overleafSync"
  | "vaultRoot"
  | "chooseVaultRoot"
  | "missingVaultRoot"
  | "retryVaultRoot"
  | "forgetVaultRoot"
  | "workspaceSetup"
  | "skipWorkspaceFolder"
  | "readVaultFile"
  | "writeVaultFile"
  | "writeVaultFileIf"
  | "readVaultBytes"
  | "writeVaultBytes"
  | "listVaultFiles"
  | "statVaultFile"
  | "removeVaultFile"
  | "trashVaultFile"
  | "drainSdkInbox"
  | "renameVaultFile"
  | "renameVaultFileNew"
  | "readLocalFile"
  | "writeLocalFile"
  | "removeLocalFile"
  | "commitVault"
  | "vaultLog"
  | "vaultFileLog"
  | "vaultReadAt"
  | "vaultSync"
  | "githubConnectStart"
  | "githubConnectFinish"
  | "githubConnectCancel"
  | "fetchTitle"
  | "fetchImage"
  | "zoteroLocal"
  | "checkUpdate"
  | "appUpdateStatus"
  | "appUpdateCheck"
  | "appUpdateInstall"
  | "onAppUpdate"
  | "signInListening"
  | "reportAppLog"
  | "readAppLog"
  | "revealAppLog"
  | "storageUsage"
  | "clearStorage"
  | "deleteLocalArtifacts"
  | "writePreference"
  | "readSecret"
  | "writeSecret"
  | "clearSecret"
  | "planWidgetState"
  | "setPlanWidget"
  | "setPlanWidgetTheme"
> & {
  pickFolder: () => Promise<string | null>;
  planWidgetData: () => Promise<unknown>;
};

/**
 * `readVaultFile` that sends the reads started in one turn as one `vaultReadMany`: loading a folder of
 * 200 notes is then one round trip, not 200 (each one a task on the page's main thread).
 */
function batchedRead(cmds: DesktopCommands): (path: string) => Promise<string | null> {
  type Waiter = { path: string; resolve: (text: string | null) => void; reject: (e: unknown) => void };
  let queued: Waiter[] = [];
  const flush = async () => {
    const batch = queued;
    queued = [];
    try {
      if (batch.length === 1) {
        batch[0]!.resolve(unwrap(await cmds.vaultRead(batch[0]!.path)));
        return;
      }
      const entries = unwrap(await cmds.vaultReadMany(batch.map((w) => w.path)));
      batch.forEach((w, i) => {
        const entry = entries[i];
        if (entry?.error) w.reject(new Error(entry.error));
        else w.resolve(entry?.text ?? null);
      });
    } catch (e) {
      for (const w of batch) w.reject(e);
    }
  };
  return (path) =>
    new Promise((resolve, reject) => {
      if (queued.push({ path, resolve, reject }) === 1) queueMicrotask(() => void flush());
    });
}

/** Binary IPC transport for vault bytes (Tauri 2 raw ArrayBuffer/Uint8Array, no base64). */
export interface VaultBinaryIpc {
  readVaultBytes(path: string): Promise<Uint8Array | null>;
  writeVaultBytes(path: string, bytes: Uint8Array): Promise<void>;
}

type RawInvoke = <T>(
  cmd: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
) => Promise<T>;

/** Normalises a rejected Tauri `ShellError` payload (`{ message, code? }`) into an `Error`. */
function toShellError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (error && typeof error === "object" && "message" in error) {
    const { message, code } = error as { message: unknown; code?: unknown };
    const err = new Error(typeof message === "string" ? message : String(message));
    if (typeof code === "string" && code.length > 0) {
      return Object.assign(err, { code });
    }
    return err;
  }
  return new Error(String(error));
}

/** Default `VaultBinaryIpc` backed by Tauri 2 binary commands (`vault_read_bytes` / `vault_write_bytes`). */
export function tauriBinaryIpc(invokeCmd: RawInvoke = invoke): VaultBinaryIpc {
  return {
    readVaultBytes: async (path) => {
      try {
        const raw = await invokeCmd<ArrayBuffer | Uint8Array | null>(
          "vault_read_bytes",
          { path },
        );
        if (raw === null) return null;
        return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      } catch (error: unknown) {
        throw toShellError(error);
      }
    },
    writeVaultBytes: async (path, bytes) => {
      try {
        await invokeCmd<void>("vault_write_bytes", bytes, {
          headers: { "x-wf-path": encodeURIComponent(path) },
        });
      } catch (error: unknown) {
        throw toShellError(error);
      }
    },
  };
}

/** Wraps the generated commands as the desktop members of `DesktopBridge`. */
export function desktopShim(
  cmds: DesktopCommands,
  events: DesktopEvents,
  binary: VaultBinaryIpc = tauriBinaryIpc(),
): DesktopShim {
  // Cast to the page's type, as preload's `call<T>` does.
  const localApi = async <T>(channel: string, args: unknown[]) =>
    unwrap(await cmds.localApiCall(channel, args)) as T;
  // Never rejects: a failed answer is logged, the sidecar's request stays unanswered.
  const answerRank = async (body: unknown[]) => {
    try {
      unwrap(await cmds.localApiCall(LOCAL_API.semanticRanked, body));
    } catch (error: unknown) {
      console.warn("Semantic ranking answer was not delivered:", error);
    }
  };
  return {
    localApiState: () => localApi<DesktopLocalApi>(LOCAL_API.state, []),
    setLocalApi: (enabled) =>
      localApi<DesktopLocalApi>(LOCAL_API.set, [enabled]),
    createLocalApiToken: (request) =>
      localApi<DesktopLocalApi>(LOCAL_API.tokenCreate, [request]),
    revokeLocalApiToken: (id) =>
      localApi<DesktopLocalApi>(LOCAL_API.tokenRevoke, [id]),
    connectMcp: () => localApi<DesktopLocalApi>(LOCAL_API.mcpConnect, []),
    disconnectMcp: () => localApi<DesktopLocalApi>(LOCAL_API.mcpDisconnect, []),
    openMcpClient: async (client) => {
      // Resolves to nothing, as in Electron; whatever the handler returned is dropped.
      await localApi<unknown>(LOCAL_API.mcpOpenClient, [client]);
    },
    // Same unlisten rule as `onVaultChange`: a stop before `listen` resolves still unlistens.
    onSemanticRank: (cb) => {
      let stopped = false;
      let unlisten: (() => void) | null = null;
      void events
        .listen(SEMANTIC_RANK_EVENT, (payload) => {
          if (stopped || !isSemanticRankPayload(payload)) return;
          const [id, query, candidates] = payload;
          // A throw or rejection still answers, with its reason, so the sidecar is never left waiting.
          void Promise.resolve()
            .then(() => cb(query, candidates))
            .then(
              (order) => answerRank([id, order]),
              (err: unknown) =>
                answerRank([id, null, err instanceof Error ? err.message : String(err)]),
            );
        })
        .then((stop) => {
          if (stopped) stop();
          else unlisten = stop;
        })
        .catch((error: unknown) => {
          console.warn("Semantic ranking will not run:", error);
        });
      return () => {
        if (stopped) return;
        stopped = true;
        unlisten?.();
        unlisten = null;
      };
    },
    embedLoad: async (model) => unwrap(await cmds.embedLoad(model)),
    embedTexts: async (model, texts, kind) =>
      finiteRows(unwrap(await cmds.embedTexts(model, texts, kind))),
    embedUnload: async (model) => {
      unwrap(await cmds.embedUnload(model));
    },
    modelDownloads: async (): Promise<ModelDownload[]> =>
      unwrap(await cmds.modelDownloads()).map((d) => ({ ...d, done: d.done ?? 0 })),
    cancelModelDownloads: async () => {
      unwrap(await cmds.cancelModelDownloads());
    },
    // Same unlisten rule as `onVaultChange`.
    onEmbedProgress: (cb) => {
      let stopped = false;
      let unlisten: (() => void) | null = null;
      void events
        .listen(EMBED_PROGRESS_EVENT, (payload) => {
          if (stopped || !isEmbedProgressPayload(payload)) return;
          cb(payload.loaded, payload.total, payload.model);
        })
        .then((stop) => {
          if (stopped) stop();
          else unlisten = stop;
        })
        .catch((error: unknown) => {
          console.warn("Model download progress will not show up live:", error);
        });
      return () => {
        if (stopped) return;
        stopped = true;
        unlisten?.();
        unlisten = null;
      };
    },
    // A stop before `listen` resolves must still unlisten, or the watch leaks.
    onVaultChange: (cb) => {
      let stopped = false;
      let unlisten: (() => void) | null = null;
      void events
        .listen(VAULT_CHANGED_EVENT, (payload) => {
          if (stopped || !Array.isArray(payload)) return;
          const paths = payload.filter((p): p is string => typeof p === "string");
          if (paths.length > 0) cb(paths);
        })
        .then((stop) => {
          if (stopped) stop();
          else unlisten = stop;
        })
        .catch((error: unknown) => {
          console.warn("Outside changes to the workspace folder will not show up live:", error);
        });
      return () => {
        if (stopped) return;
        stopped = true;
        unlisten?.();
        unlisten = null;
      };
    },
    // Same unlisten rule as `onVaultChange`.
    onVaultWatchLost: (cb) => {
      let stopped = false;
      let unlisten: (() => void) | null = null;
      void events
        .listen(VAULT_WATCH_LOST_EVENT, (payload) => {
          if (stopped || typeof payload !== "string") return;
          cb(payload);
        })
        .then((stop) => {
          if (stopped) stop();
          else unlisten = stop;
        })
        .catch((error: unknown) => {
          console.warn("A lost workspace folder watch will not be reported:", error);
        });
      return () => {
        if (stopped) return;
        stopped = true;
        unlisten?.();
        unlisten = null;
      };
    },
    inkAvailable: async () => {
      try {
        return unwrap(await cmds.inkAvailable());
      } catch {
        return false;
      }
    },
    inkHapticsAvailable: async () => {
      try {
        return unwrap(await cmds.inkHapticsAvailable());
      } catch {
        return false;
      }
    },
    inkRecognise: async (request) =>
      toInkResult(
        unwrap(
          await cmds.inkRecognise({
            lines: request.lines.map((l) => ({ strokes: l.strokes })),
            vocabulary: request.vocabulary ?? null,
            lang: request.lang ?? null,
          }),
        ),
      ),
    // Haptics are fire and forget, so a failed send is dropped like a failed log.
    inkHaptics: (message) => {
      void cmds
        .inkHaptics(message)
        .then((reply) => unwrap(reply))
        .catch(() => {});
    },
    mattermostSignIn: async (serverUrl) =>
      unwrap(await cmds.mattermostSignIn(serverUrl)),
    overleafSignIn: async () => unwrap(await cmds.overleafSignIn()),
    mattermostPost: async (req) =>
      unwrap(
        await cmds.mattermostPost({
          serverUrl: req.serverUrl,
          token: req.token,
          channelId: req.channelId,
          message: req.message,
        }),
      ),
    readOverleafProject: async (projectId, entryFile) =>
      unwrap(await cmds.overleafRead(projectId, entryFile)),
    overleafSync: async (request) => {
      const projectId = request.action === "list" ? null : request.projectId;
      const folder =
        request.action === "link" ? (request.folder ?? null) : null;
      return unwrap(await cmds.overleafSync(request.action, projectId, folder));
    },
    vaultRoot: async () => unwrap(await cmds.vaultRoot()),
    chooseVaultRoot: async () => choiceRoot(unwrap(await cmds.vaultChoose())),
    missingVaultRoot: async () => unwrap(await cmds.vaultMissing()),
    retryVaultRoot: async () => choiceRoot(unwrap(await cmds.vaultRetry())),
    forgetVaultRoot: async () => unwrap(await cmds.vaultForget()).warnings,
    workspaceSetup: async () => unwrap(await cmds.workspaceSetup()),
    skipWorkspaceFolder: async () => choiceRoot(unwrap(await cmds.workspaceSkip())),
    readVaultFile: batchedRead(cmds),
    writeVaultFile: async (path, contents) => {
      unwrap(await cmds.vaultWrite(path, contents));
    },
    writeVaultFileIf: async (path, contents, expected) =>
      unwrap(await cmds.vaultWriteIf(path, contents, expected)),
    readVaultBytes: (path) => binary.readVaultBytes(path),
    writeVaultBytes: (path, bytes) => binary.writeVaultBytes(path, bytes),
    listVaultFiles: async (path) => unwrap(await cmds.vaultList(path ?? null)),
    statVaultFile: async (path) => unwrap(await cmds.vaultStat(path)),
    removeVaultFile: async (path) => {
      unwrap(await cmds.vaultRemove(path));
    },
    trashVaultFile: async (path) => {
      unwrap(await cmds.fileDelete(path));
    },
    drainSdkInbox: async (rows) => {
      const reply = unwrap(await cmds.sdkInboxDrain(rows));
      return { acked: reply.acked as number[], skipped: reply.skipped };
    },
    renameVaultFile: async (from, to) => {
      unwrap(await cmds.vaultRename(from, to));
    },
    renameVaultFileNew: async (from, to) => unwrap(await cmds.vaultRenameNew(from, to)),
    readLocalFile: async (bucket, path) => {
      const data = unwrap(await cmds.localFileRead(bucket, path));
      return data === null ? null : fromBase64(data);
    },
    writeLocalFile: async (bucket, path, bytes) => {
      unwrap(await cmds.localFileWrite(bucket, path, toBase64(bytes)));
    },
    removeLocalFile: async (bucket, path) => {
      unwrap(await cmds.localFileRemove(bucket, path));
    },
    commitVault: async () => unwrap(await cmds.vaultCommit()),
    vaultLog: async (limit) => unwrap(await cmds.vaultLog(limit)),
    vaultFileLog: async (path, limit) => unwrap(await cmds.vaultFileLog(path, limit)),
    vaultReadAt: async (oid, path) => unwrap(await cmds.vaultReadAt(oid, path)),
    vaultSync: async (action) => unwrap(await cmds.vaultSync(action)),
    githubConnectStart: async () => unwrap(await cmds.githubConnectStart()),
    githubConnectFinish: async (name) => unwrap(await cmds.githubConnectFinish(name)),
    githubConnectCancel: async () => {
      unwrap(await cmds.githubConnectCancel());
    },
    fetchTitle: async (url) => unwrap(await cmds.fetchTitle(url)),
    fetchImage: async (url) => {
      const image = unwrap(await cmds.fetchImage(url));
      return {
        bytes: exactBytes(fromBase64(image.bytes)),
        contentType: image.contentType,
        url: image.url,
      };
    },
    zoteroLocal: async (url) => unwrap(await cmds.zoteroLocal(url)),
    checkUpdate: async () => unwrap(await cmds.updateCheck()),
    appUpdateStatus: async () => toDesktopAppUpdate(await cmds.appUpdateStatus()),
    appUpdateCheck: async () => toDesktopAppUpdate(await cmds.appUpdateCheck()),
    appUpdateInstall: async () => toDesktopAppUpdate(await cmds.appUpdateInstall()),
    // Same unlisten rule as `onVaultChange`.
    onAppUpdate: (cb) => {
      let stopped = false;
      let unlisten: (() => void) | null = null;
      void events
        .listen(APP_UPDATE_EVENT, (payload) => {
          if (stopped || !isAppUpdatePayload(payload)) return;
          cb(toDesktopAppUpdate(payload));
        })
        .then((stop) => {
          if (stopped) stop();
          else unlisten = stop;
        })
        .catch((error: unknown) => {
          console.warn("Update progress will not show up live:", error);
        });
      return () => {
        if (stopped) return;
        stopped = true;
        unlisten?.();
        unlisten = null;
      };
    },
    // A failed question is no reason to ask for a pasted link, so it counts as listening.
    signInListening: async () => {
      try {
        return unwrap(await cmds.signInListening());
      } catch {
        return true;
      }
    },
    // Logging must never throw into the page, so a failed report is dropped.
    reportAppLog: (entry) => {
      void cmds
        .appLogReport({
          level: entry.level,
          source: entry.source,
          message: entry.message,
          detail: entry.detail ?? null,
        })
        .catch(() => {});
    },
    readAppLog: async () => unwrap(await cmds.appLogRead()),
    revealAppLog: async () => {
      unwrap(await cmds.appLogReveal());
    },
    storageUsage: async (): Promise<DesktopStorageArea[]> =>
      unwrap(await cmds.appStorageUsage()).map((area) => ({
        id: area.id,
        bytes: area.bytes ?? 0,
        files: area.files ?? 0,
        limit: area.limit ?? null,
      })),
    clearStorage: async (id) => {
      unwrap(await cmds.appStorageClear(id));
    },
    deleteLocalArtifacts: async (experimentId) => {
      unwrap(await cmds.localArtifactsDelete(experimentId));
    },
    writePreference: async (name, value) => {
      unwrap(await cmds.preferenceWrite(name, value));
    },
    readSecret: async (name) => unwrap(await cmds.secretRead(name)),
    writeSecret: async (name, value) => {
      unwrap(await cmds.secretWrite(name, value));
    },
    clearSecret: async (name) => {
      unwrap(await cmds.secretClear(name));
    },
    planWidgetState: async () => unwrap(await cmds.planWidgetState()),
    setPlanWidget: async (on) => unwrap(await cmds.planWidgetSet(on)),
    setPlanWidgetTheme: (palette) => {
      void cmds.planWidgetTheme(palette).catch(() => {});
    },
    pickFolder: async () => unwrap(await cmds.pickFolder()),
    planWidgetData: async () => unwrap(await cmds.planWidgetData()),
  };
}

/** An ArrayBuffer holding exactly `body`'s bytes, not the whole buffer it views. */
function exactBytes(body: Uint8Array): ArrayBuffer {
  return body.buffer.slice(
    body.byteOffset,
    body.byteOffset + body.byteLength,
  ) as ArrayBuffer;
}
