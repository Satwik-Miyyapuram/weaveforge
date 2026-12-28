import type { CSSProperties } from "react";
import type { Experiment } from "@weaveforge/core";
import { Button } from "@/components/button";
import { statusLabel } from "@/components/status-select";
import { ArrowDownIcon, ArrowUpIcon } from "@/components/view-icons";
import { stateOf } from "@/lib/head-count";
import { isOfflineBuild } from "@/deployment/build-target";
import { readyCore, typedCore } from "@/lib/rust-core";

/** Okabe-Ito: a ticked run's series colour, by its place among the ticked runs. */
export const RUN_COLORS = ["#0072b2", "#d55e00", "#009e73", "#cc79a7", "#e69f00", "#56b4e9"] as const;

export function runColor(selected: readonly string[], id: string): string | null {
  const i = selected.indexOf(id);
  return i < 0 ? null : RUN_COLORS[i % RUN_COLORS.length]!;
}

function asNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** Per metric, the ticked run holding the best value (lower or higher, by the metric's name). */
function bestRuns(rows: readonly Experiment[], selected: readonly string[], metricKeys: readonly string[]): Map<string, string> {
  const core = readyCore();
  const best = new Map<string, string>();
  for (const k of metricKeys) {
    const lower = core.metricLowerIsBetter(k);
    let pick: { id: string; v: number } | null = null;
    for (const e of rows) {
      const v = selected.includes(e.id) ? asNumber(e.metrics?.[k]) : null;
      if (v !== null && (!pick || (lower ? v < pick.v : v > pick.v))) pick = { id: e.id, v };
    }
    if (pick) best.set(k, pick.id);
  }
  return best;
}

/** The compare header's chips: how many runs are ticked, and the best of them on the first metric. */
export function compareChips(rows: readonly Experiment[], selected: readonly string[], metricKeys: readonly string[]): string[] {
  const chips = [`${selected.length} ticked`];
  const first = metricKeys[0];
  const id = first ? bestRuns(rows, selected, [first]).get(first) : undefined;
  const name = rows.find((e) => e.id === id)?.name;
  if (first && name) chips.push(`best ${first}: ${name}`);
  return chips;
}

/**
 * The runs table (mock B, design rules §11). Ticking a run gives its row the
 * series colour; the best ticked value per metric is a `done` chip; `picked`
 * is the one metric a phone shows.
 */
export function RunsTable({
  rows,
  metricKeys,
  selected,
  onToggle,
  sortKey,
  sortDir,
  onSort,
  picked,
}: {
  rows: readonly Experiment[];
  metricKeys: readonly string[];
  selected: readonly string[];
  onToggle: (id: string) => void;
  sortKey: string | null;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
  picked: string | null;
}) {
  const core = readyCore();
  const best = bestRuns(rows, selected, metricKeys);
  return (
    <div className="card cx" style={{ "--cx-n": metricKeys.length } as CSSProperties}>
      <div className="cx-row cx-head">
        <span></span>
        <span>Run</span>
        <span>Status</span>
        {metricKeys.map((k) => {
          const lower = core.metricLowerIsBetter(k);
          return (
            <Button
              key={k}
              variant="link"
              title={lower ? "lower is better" : "higher is better"}
              aria-sort={sortKey === k ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
              onClick={() => onSort(k)}
            >
              {k}
              {lower ? <ArrowDownIcon /> : <ArrowUpIcon />}
            </Button>
          );
        })}
      </div>
      {rows.length === 0 && <p className="muted">No runs to compare yet.</p>}
      {rows.map((e) => {
        const color = runColor(selected, e.id);
        return (
          <div key={e.id} className={color ? "cx-row is-on" : "cx-row"} style={color ? ({ "--run": color } as CSSProperties) : undefined}>
            <label className="cx-tick">
              <input className="wf-check" type="checkbox" checked={color !== null} onChange={() => onToggle(e.id)} aria-label={`Compare ${e.name}`} />
            </label>
            <span className="cx-run">
              <Button variant="link" href={core.experimentHref(e.id, isOfflineBuild())}>
                <b>{e.name}</b>
              </Button>
              {e.hypothesis ? <span className="muted">{e.hypothesis}</span> : null}
            </span>
            <span className="cx-st">
              <span className="state-chip" data-state={stateOf(e.status)}>
                {statusLabel(e.status)}
              </span>
            </span>
            {metricKeys.map((k) => {
              const raw = e.metrics?.[k];
              const on = k === picked ? "true" : undefined;
              if (raw === undefined)
                return (
                  <span key={k} className="cx-v is-none" data-k={k} data-on={on}>
                    —
                  </span>
                );
              const text = typedCore().formatMetricCell(k, raw);
              return (
                <span key={k} className="cx-v" data-k={k} data-on={on}>
                  {best.get(k) === e.id ? <span className="state-chip" data-state="done">{text}</span> : text}
                </span>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
