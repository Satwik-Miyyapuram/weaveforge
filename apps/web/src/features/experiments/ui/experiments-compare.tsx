"use client";

import { type CSSProperties, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { type Experiment, type MetricPoint } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Button } from "@/components/button";
import { ViewSwitch } from "@/components/view-switch";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import { readyCore } from "@/lib/rust-core";
import { RunsTable, runColor } from "./compare-runs";
const MetricChart = dynamic(() => import("./metric-chart").then((m) => m.MetricChart), { ssr: false });
import { usePolledLoad } from "./use-polled-load";

function asNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Compare view (mock B, design rules §11): a Runs table to tick runs, then
 * their curves, one chart per metric with one shared legend. A phone picks
 * one metric and shows only its value and chart. The screen owns the ticked
 * runs so its header can count them.
 */
export function CompareView({
  experiments,
  selected,
  onToggle,
}: {
  experiments: Experiment[];
  selected: string[];
  onToggle: (id: string) => void;
}) {
  const metricKeys = useMemo(() => readyCore().metricKeysOf(experiments), [experiments]);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [pickedKey, setPicked] = useState<string | null>(null);
  const picked = pickedKey && metricKeys.includes(pickedKey) ? pickedKey : (metricKeys[0] ?? null);

  const rows = useMemo(() => {
    const list = [...experiments];
    if (sortKey) {
      list.sort((a, b) => {
        const av = asNumber(a.metrics?.[sortKey]);
        const bv = asNumber(b.metrics?.[sortKey]);
        if (av === null && bv === null) return 0;
        if (av === null) return 1;
        if (bv === null) return -1;
        return sortDir === "asc" ? av - bv : bv - av;
      });
    }
    return list;
  }, [experiments, sortKey, sortDir]);

  function toggleSort(k: string) {
    if (sortKey === k) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(k);
      setSortDir(readyCore().metricLowerIsBetter(k) ? "asc" : "desc");
    }
  }

  const chosen = useMemo(
    () => selected.map((id) => experiments.find((e) => e.id === id)).filter((e): e is Experiment => !!e),
    [experiments, selected],
  );

  return (
    <div className="cx-wrap">
      {metricKeys.length > 1 && picked && (
        <div className="cx-pick">
          <ViewSwitch label="Metric" value={picked} onChange={setPicked} options={metricKeys.map((k) => ({ value: k, label: k }))} />
        </div>
      )}
      <section className="sc-sec">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          <h2 className="sc-h" style={{ margin: 0 }}>Runs <span className="sc-n">tick to plot</span></h2>
          {rows.length > 0 && (
            <div style={{ display: "inline-flex", gap: 6 }}>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  const topIds = rows.slice(0, 3).map((r) => r.id);
                  for (const id of selected) if (!topIds.includes(id)) onToggle(id);
                  for (const id of topIds) if (!selected.includes(id)) onToggle(id);
                }}
              >
                Tick top 3
              </Button>
              {selected.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    for (const id of selected) onToggle(id);
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          )}
        </div>
        <RunsTable
          rows={rows}
          metricKeys={metricKeys}
          selected={selected}
          onToggle={onToggle}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={toggleSort}
          picked={picked}
        />
      </section>
      {chosen.length > 0 && (
        <section className="sc-sec cx-curves">
          <h2 className="sc-h">
            Curves <span className="sc-n">{chosen.length === 1 ? "1 run" : `${chosen.length} runs`}</span>
          </h2>
          <div className="cx-legend">
            {chosen.map((e) => (
              <span key={e.id} className="cx-key" style={{ "--run": runColor(selected, e.id) } as CSSProperties}>
                <i></i>
                {e.name}
              </span>
            ))}
          </div>
          <OverlayCharts experiments={chosen} selected={selected} picked={picked} />
        </section>
      )}
    </div>
  );
}

/** Fetches the ticked runs' histories and overlays them, one chart per metric. */
function OverlayCharts({ experiments, selected, picked }: { experiments: Experiment[]; selected: string[]; picked: string | null }) {
  /** Oldest first so uPlot draws newer runs on top of older ones. */
  const ordered = useMemo(
    () => [...experiments].sort((a, b) => readyCore().experimentActivityAt(a) - readyCore().experimentActivityAt(b)),
    [experiments],
  );
  const ids = ordered.map((e) => e.id).join(",");
  // A hidden kept screen stops polling; showing it again refreshes at once.
  const onScreen = useScreenActive();
  // One run failing to load shows as no curve for that run, not an error.
  const { data } = usePolledLoad(
    ids,
    () =>
      Promise.all(
        ordered.map((e) =>
          getContainer().experiments.metricHistory(e.id)
            .then((h) => [e.id, h] as const)
            .catch(() => [e.id, [] as MetricPoint[]] as const),
        ),
      ).then((entries) => Object.fromEntries(entries) as Record<string, MetricPoint[]>),
    onScreen ? 5000 : null,
  );

  /** One stable series list per metric, so a chart only redraws when its data changes. */
  const seriesByMetric = useMemo(() => {
    const hist = data ?? {};
    const names = new Set<string>();
    Object.values(hist).forEach((pts) => pts.forEach((p) => names.add(p.metric)));
    return [...names].sort().map((m) => [
      m,
      ordered
        .map((e) => ({
          id: e.id,
          label: e.name,
          color: runColor(selected, e.id) ?? "#0072b2",
          zOrder: readyCore().experimentActivityAt(e),
          points: (hist[e.id] ?? []).filter((p) => p.metric === m),
        }))
        .filter((s) => s.points.length > 0),
    ] as const);
  }, [data, ordered, selected]);

  if (seriesByMetric.length === 0)
    return <p className="muted">Ticked runs have no logged curves to overlay yet.</p>;

  // A phone shows the picked metric's chart, or the first when that metric has no curve.
  const shown = seriesByMetric.some(([m]) => m === picked) ? picked : seriesByMetric[0]![0];
  return (
    <div className="cx-charts">
      {seriesByMetric.map(([m, series]) => (
        <div key={m} className="cx-chart" data-on={m === shown ? "true" : undefined}>
          <MetricChart
            metric={m}
            height={240}
            series={series}
            showLegend={false}
            note={readyCore().metricLowerIsBetter(m) ? "lower is better" : "higher is better"}
          />
        </div>
      ))}
    </div>
  );
}
