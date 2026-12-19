import { ValidationError } from "../../../shared/errors.js";
import type {
  Identifiable,
  IReadableRepository,
  IWritableRepository,
} from "../../../shared/parts.js";

// --- experiment ---
/** Types for experiment. Its logic is in Rust (crates/wf-core, exposed by wf-wasm). */
export type ExperimentStatus =
  | "planned"
  | "running"
  | "done"
  | "failed"
  | "abandoned";

export const EXPERIMENT_STATUSES: readonly ExperimentStatus[] = [
  "planned",
  "running",
  "done",
  "failed",
  "abandoned",
];

export interface Experiment extends Identifiable {
  id: string;
  name: string;
  hypothesis?: string;
  status: ExperimentStatus;
  repoUrl?: string;
  commitSha?: string;
  branch?: string;
  runCommand?: string;
  /** Hyperparameters / dataset / seed. */
  config: Record<string, unknown>;
  /** {"val_loss": 0.118, "mig": 0.41, ...} */
  metrics: Record<string, unknown>;
  /** Links to checkpoints / plots (W&B, Storage, etc.). */
  artifacts: string[];
  resultNote?: string;
  startedAt?: string;
  /**
   * When the run reached a terminal status. Invariant: present iff `status` is terminal, enforced by
   * {@link createExperiment} and {@link statusPatchForExperiment} rather than the type.
   */
  finishedAt?: string;
  /** Paper this run tests/implements. */
  relatedPaper?: string;
  createdAt: string;
}

export interface NewExperimentInput {
  name: string;
  hypothesis?: string;
  status?: ExperimentStatus;
  repoUrl?: string;
  commitSha?: string;
  branch?: string;
  runCommand?: string;
  config?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  artifacts?: string[];
  resultNote?: string;
  relatedPaper?: string;
}

export interface ExperimentFilter {
  status?: ExperimentStatus;
  /** Case-insensitive substring match against name. */
  nameContains?: string;
  relatedPaper?: string;
}

export class ExperimentValidationError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = "ExperimentValidationError";
  }
}

/** The statuses that end a run. Kept here so `finishedAt` has one definition. */
export const TERMINAL_EXPERIMENT_STATUSES: readonly ExperimentStatus[] = [
  "done",
  "failed",
  "abandoned",
];

/** Running experiments with no finish and no activity this long are treated as dead. */
export const STALE_RUNNING_MS = 2 * 60 * 1000;

// --- parts ---
// --- downsample-metrics ---
/**
 * Bound a series' point count so `experiment_metrics` cannot grow without limit. Every point below
 * {@link KEEP_ALL_BELOW_STEP} is kept; past it the sample rate halves per octave of step, so storage is
 * logarithmic in run length. Keyed on `step` alone so ingest and retention agree (deterministic,
 * idempotent). The newest point of a series is always kept (Rust `plan_series_ingest`).
 */
/** Below this step every point is kept, whatever the metric. */
export const KEEP_ALL_BELOW_STEP = 10_000;

export interface DownsampleDecision<T> {
  /** Points to write. */
  keep: T[];
  /** Step of a stored newest point that is now superseded and off the grid, or null. */
  supersededTipStep: number | null;
}

// --- experiment-repository ---
/** Repository contract for experiments (DIP). */
/**
 * Fields an edit changes. A key present with `undefined` clears that field;
 * an absent key is left as stored.
 */
export type ExperimentPatch = Partial<Omit<Experiment, "id" | "createdAt">>;

export interface IExperimentRepository
  extends IReadableRepository<Experiment, ExperimentFilter>,
    IWritableRepository<Experiment> {
  /**
   * Write only `fields` of an existing run. Edits go through here rather than
   * `save`, so two edits in flight together cannot undo each other's field.
   */
  patch(id: string, fields: ExperimentPatch): Promise<void>;
}

/** Run operations (Rust `experiments` repo arms; was ManageExperimentUseCase). */
export interface IExperimentManager {
  add(input: NewExperimentInput): Promise<Experiment>;
  setStatus(id: string, status: ExperimentStatus): Promise<Experiment>;
  recordMetrics(id: string, metrics: Record<string, unknown>): Promise<Experiment>;
  addArtifacts(id: string, entries: readonly string[]): Promise<Experiment>;
  /** `base`: the note the editor started from; a note changed since is kept and this save is refused (ConflictError). */
  setResultNote(id: string, note: string, base?: string): Promise<Experiment>;
  remove(id: string): Promise<void>;
}

// --- metric-point ---
/**
 * Step-indexed metric history: one sample of one metric at one step, read from the `experiment_metrics`
 * view (loose points plus packed chunks). Behind the dashboard's training curves.
 */
export interface MetricPoint {
  experimentId: string;
  metric: string;
  step: number;
  value: number;
  /** ISO wall-clock time of the sample, if the source provided one. */
  wallTime?: string;
}

/**
 * Writing curves. The Python SDK is the real writer (ingest API); this serves the in-memory double and
 * the contract suite.
 */
export interface IMetricWriter {
  append(points: MetricPoint[]): Promise<void>;
}

/** How many points a reader can use; required so every caller states its drawing budget. */
export interface MetricBudget {
  /** Ceiling for the result, per metric: each overlaid series needs its own resolution. */
  readonly maxPoints: number;
}

/** Drawing one run's curves: samples, in step order. */
export interface IMetricHistoryReader {
  /**
   * Samples for an experiment (optionally one metric), step-ordered. Above `budget` the series is
   * strided (never averaged, which hides spikes); each metric's first and last sample always survive.
   * No unbudgeted variant: a complete read belongs behind its own method.
   */
  history(experimentId: string, metric: string | undefined, budget: MetricBudget): Promise<MetricPoint[]>;
}

/**
 * The experiments list's freshness read-model: when each run last logged. An aggregate, one row per
 * experiment, not a slice of the curve reader (that cost O(points) and broke under row caps).
 */
export interface IExperimentActivityReader {
  /** Latest sample wall-clock (epoch ms) per experiment — for stale-run detection. */
  latestActivityAt(experimentIds: readonly string[]): Promise<Map<string, number>>;
}

/**
 * Everything an adapter implements, and what the contract suite checks. A composition: consumers take
 * the narrow port they use.
 */
export type IMetricRepository = IMetricWriter & IMetricHistoryReader & IExperimentActivityReader;
