import type { Experiment } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";

export type ExperimentSortKey = "updated" | "name";

/** The Experiments sort menu; Updated (latest activity first) is the default. */
export const EXPERIMENT_SORTS: readonly { value: ExperimentSortKey; label: string }[] = [
  { value: "updated", label: "Sort: Updated" },
  { value: "name", label: "Sort: Name" },
];

/** A stored sort key, or the default when it is not one of {@link EXPERIMENT_SORTS}. */
export function sanitizeExperimentSort(value: string): ExperimentSortKey {
  return EXPERIMENT_SORTS.some((s) => s.value === value) ? (value as ExperimentSortKey) : "updated";
}

/** A sorted copy: latest activity first, or by name. */
export function sortExperiments(list: readonly Experiment[], key: ExperimentSortKey): Experiment[] {
  const core = readyCore();
  return key === "name"
    ? [...list].sort((a, b) => a.name.localeCompare(b.name))
    : [...list].sort((a, b) => core.experimentActivityAt(b) - core.experimentActivityAt(a));
}
