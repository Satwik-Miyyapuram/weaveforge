/**
 * Experiment metrics as CSV chunks beside the experiment file (0.9.7 L3):
 * `<experiment file minus .md>/metrics/main/<batch>.csv`, the format of
 * `wf_core::metric_csv` (shared with the SDK and the upgrade export).
 *
 * Laws (proved in test/file-metric-repo.test.ts):
 * - Each `append` batch is one write-once chunk named by its content, so a
 *   retried batch writes nothing new.
 * - `history` merges every chunk (one point per run, step and metric) and
 *   thins each metric to about `maxPoints`, keeping the first and last point.
 * - A chunk that does not decode is skipped and reported, never fatal.
 */
import {
  ConflictError,
  NotFoundError,
  type Experiment,
  type IMetricRepository,
  type IWorkspaceFs,
  type MetricBudget,
  type MetricPoint,
} from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { FileEntityStore, type ProjectRoot } from "./file-entity-store";
import { sha256Hex } from "@/lib/hex";

/** Points from the app go to one run, as the SDK's default. */
const RUN = "main";
const METRIC_READ_CONCURRENCY = 6;

interface Row {
  run: string;
  step: number;
  metric: string;
  value: number;
  time?: string;
}

async function batchId(text: string): Promise<string> {
  return `l${(await sha256Hex(text)).slice(0, 16)}`;
}

export class FileMetricRepository implements IMetricRepository {
  private readonly experiments: FileEntityStore<Experiment>;

  constructor(
    private readonly fs: IWorkspaceFs,
    root: ProjectRoot,
    /** Optional id → metrics folder cache, for a caller whose experiments do not move meanwhile (the upgrade export). */
    private readonly dirs?: Map<string, string>,
  ) {
    this.experiments = new FileEntityStore<Experiment>(fs, root, "experiment");
  }

  async append(points: MetricPoint[]): Promise<void> {
    const byExperiment = new Map<string, MetricPoint[]>();
    for (const p of points) {
      let list = byExperiment.get(p.experimentId);
      if (!list) {
        list = [];
        byExperiment.set(p.experimentId, list);
      }
      list.push(p);
    }
    for (const [id, batch] of byExperiment) {
      const dir = await this.metricsDir(id);
      if (!dir) throw new NotFoundError(`No experiment with id "${id}".`);
      const rows: Row[] = batch.map((p) => ({
        run: RUN,
        step: p.step,
        metric: p.metric,
        value: p.value,
        ...(p.wallTime ? { time: p.wallTime } : {}),
      }));
      const text = readyCore().metricCsvEncode(rows);
      const path = `${dir}/${RUN}/${await batchId(text)}.csv`;
      await this.fs.mkdirp(path.slice(0, path.lastIndexOf("/")));
      // Write-once: the same batch again finds its chunk already there.
      if (!this.fs.writeTextIf) throw new Error(`${path}: this workspace cannot write without overwriting.`);
      if (!(await this.fs.writeTextIf(path, text, null))) {
        // Same batch again: the chunk already holds these exact bytes. Different bytes under the name are a conflict.
        if ((await this.fs.readText(path)) !== text) {
          throw new ConflictError(`conflict: metric chunk ${path} differs from the file on disk; kept the file's version`);
        }
      }
    }
  }

  async history(experimentId: string, metric: string | undefined, budget: MetricBudget): Promise<MetricPoint[]> {
    return (await this.rows(experimentId, metric, budget.maxPoints)).map((r) => ({
      experimentId,
      metric: r.metric,
      step: r.step,
      value: r.value,
      ...(r.time ? { wallTime: r.time } : {}),
    }));
  }

  async latestActivityAt(ids: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;

    let resolvedDirs: Map<string, string> | undefined;
    if (ids.some((id) => !this.dirs?.has(id))) {
      resolvedDirs = new Map<string, string>();
      for (const found of await this.experiments.readAll()) {
        const dir = `${found.path.replace(/\.md$/, "")}/metrics`;
        resolvedDirs.set(found.row.id, dir);
        this.dirs?.set(found.row.id, dir);
      }
    }

    let cursor = 0;
    const worker = async () => {
      while (cursor < ids.length) {
        const id = ids[cursor++]!;
        const dir = this.dirs?.get(id) ?? resolvedDirs?.get(id) ?? null;
        let latest = Number.NaN;
        for (const r of await this.rowsFromDir(dir, undefined, 0)) {
          const t = r.time ? Date.parse(r.time) : Number.NaN;
          if (!Number.isNaN(t) && !(t <= latest)) latest = t;
        }
        if (!Number.isNaN(latest)) out.set(id, latest);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(METRIC_READ_CONCURRENCY, ids.length) }, () => worker()),
    );
    return out;
  }

  /** The experiment's `metrics` folder, or null when the experiment does not exist. */
  private async metricsDir(id: string): Promise<string | null> {
    const cached = this.dirs?.get(id);
    if (cached) return cached;
    const found = await this.experiments.find(id);
    const dir = found ? `${found.path.replace(/\.md$/, "")}/metrics` : null;
    if (dir) this.dirs?.set(id, dir);
    return dir;
  }

  private async rows(experimentId: string, metric: string | undefined, maxPoints: number): Promise<Row[]> {
    return this.rowsFromDir(await this.metricsDir(experimentId), metric, maxPoints);
  }

  private async rowsFromDir(dir: string | null, metric: string | undefined, maxPoints: number): Promise<Row[]> {
    if (!dir || !(await this.fs.stat(dir))) return [];
    const paths: string[] = [];
    for await (const e of this.fs.walk(dir)) if (e.kind === "file" && e.path.endsWith(".csv")) paths.push(e.path);
    paths.sort();
    const texts = await Promise.all(paths.map((p) => this.fs.readText(p)));
    const { rows, bad } = readyCore().metricCsvHistory(texts, metric, maxPoints) as { rows: Row[]; bad: number[] };
    for (const i of bad) console.warn(`Skipped ${paths[i]}: not a metrics chunk.`);
    return rows;
  }
}
