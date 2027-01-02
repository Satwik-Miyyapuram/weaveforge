"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { EntityCard } from "@/components/entity-card";
import { CardMenu } from "@/components/card-menu";
import {
  alignSeries,
  DEFAULT_COLORS,
  emaSmooth,
  formatTicks,
  readPrefs,
  SMOOTHING,
  writePrefs,
  type MetricSeries,
} from "./metric-chart-data";
import { Chip } from "@/components/controls";
import { useHeldWhileHidden } from "@/lib/hooks/use-released-while-hidden";
import { readyCore } from "@/lib/rust-core";

export type { MetricSeries };

// Lives in core so Node tests can import it without this file's CSS import.


interface MetricChartProps {
  /** Metric name from the SDK — used as the chart title. */
  metric: string;
  series: MetricSeries[];
  height?: number;
  /** Run toggles; default on when this chart overlays 2+ runs. */
  showLegend?: boolean;
  /** A muted line after the title, e.g. "lower is better". */
  note?: string;
}

function readCssVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

interface Hover {
  step: number;
  left: number;
  top: number;
  flip: boolean;
  rows: { label: string; color: string; value: number }[];
}

function ChartHoverTooltip({
  metric,
  listenerRef,
}: {
  metric: string;
  listenerRef: MutableRefObject<((next: Hover | null) => void) | null>;
}) {
  const [hover, setHover] = useState<Hover | null>(null);
  useEffect(() => {
    listenerRef.current = setHover;
    return () => {
      if (listenerRef.current === setHover) listenerRef.current = null;
    };
  }, [listenerRef]);
  if (!hover) return null;
  return (
    <div className="metric-chart-tip" data-flip={hover.flip || undefined} style={{ left: hover.left, top: hover.top }}>
      <div className="metric-chart-tip-step">step {hover.step}</div>
      {hover.rows.map((row) => (
        <div key={row.label} className="metric-chart-tip-row">
          <span className="metric-chart-swatch" style={{ background: row.color }} />
          <span>{row.label}</span>
          <b>{readyCore().formatMetricValue(metric, row.value)}</b>
        </div>
      ))}
    </div>
  );
}

/**
 * Canvas line chart (uPlot) in a card. Titles and series come from whatever
 * names the user logs via the SDK — no hard-coded accuracy/loss layout.
 */
export function MetricChart({ metric, series, height: baseHeight = 240, showLegend, note }: MetricChartProps) {
  const keepPlot = useHeldWhileHidden();
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  // Run id for each uPlot series after x; raw lines are not the run's "main" line.
  const ownerRef = useRef<{ id: string; main: boolean }[]>([]);
  const hoverListenerRef = useRef<((next: Hover | null) => void) | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(readPrefs(metric).hidden));
  const [smooth, setSmooth] = useState<number>(() => readPrefs(metric).smooth);
  // Narrower cards step down chrome so the plot keeps most of the card.
  const [width, setWidth] = useState(0);
  const tierRef = useRef<ReturnType<ReturnType<typeof readyCore>["plotTier"]> | null>(null);
  const [tierEpoch, setTierEpoch] = useState(0);
  // Chrome drops by measured fit: max, then min, then legend names.
  const statsRef = useRef<HTMLSpanElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ stats: 3, names: true });
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;

  useEffect(() => {
    writePrefs(metric, { hidden: [...hidden], smooth });
  }, [metric, hidden, smooth]);

  const prepared = useMemo(() => {
    const nonEmpty = series
      .filter((s) => s.points.length > 0)
      .sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
    if (nonEmpty.length === 0) return null;
    const { steps, aligned } = alignSeries(nonEmpty);
    if (steps.length === 0) return null;
    const runs = aligned.map((s, i) => ({ ...s, color: s.color ?? DEFAULT_COLORS[i % DEFAULT_COLORS.length]! }));
    return { steps, runs, multi: runs.length > 1 };
  }, [series]);

  const stats = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    let latestStep = -Infinity;
    let latestValue = 0;
    let count = 0;
    for (const s of series) {
      for (const p of s.points) {
        if (p.value < min) min = p.value;
        if (p.value > max) max = p.value;
        if (p.step >= latestStep) {
          latestStep = p.step;
          latestValue = p.value;
        }
        count += 1;
      }
    }
    if (count === 0) return null;
    return { min, max, last: latestValue };
  }, [series]);

  useEffect(() => {
    const el = containerRef.current;
    const clearHover = hoverListenerRef.current;
    if (!keepPlot || !el || !prepared) return;

    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;

    void import("uplot").then(({ default: UPlot }) => {
      if (cancelled) return;

      const muted = readCssVar("--muted", "#8b949e");
      const line = readCssVar("--line", "#30363d");
      const surface = readCssVar("--surface", "#ffffff");
      const w0 = Math.max(el.clientWidth || 0, 1);
      const initialTier = readyCore().plotTier(w0);
      tierRef.current = initialTier;
      setWidth(w0);
      const spec = readyCore().axisSpec(initialTier);
      const font = `${spec.font}px system-ui, sans-serif`;
      const labelFont = `600 ${spec.font}px system-ui, sans-serif`;

      // Per run: faint raw line when smoothed, then the drawn line.
      // Gaps are `null` in both arrays; uPlot reads them as gaps, the number[] type just does not say so.
      const asPlot = (values: readonly (number | null)[]): number[] => values as number[];
      const data: uPlot.AlignedData = [asPlot(prepared.steps)];
      const seriesOpts: uPlot.Series[] = [{}];
      const owner: { id: string; main: boolean }[] = [];
      for (const r of prepared.runs) {
        const show = !hiddenRef.current.has(r.id);
        if (smooth > 0) {
          data.push(asPlot(r.values));
          seriesOpts.push({ label: `${r.label} raw`, stroke: `${r.color}40`, width: 1, spanGaps: true, show, points: { show: false } });
          owner.push({ id: r.id, main: false });
        }
        data.push(asPlot(emaSmooth(r.values, smooth)));
        seriesOpts.push({ label: r.label, stroke: r.color, width: 2, spanGaps: true, show });
        owner.push({ id: r.id, main: true });
      }
      ownerRef.current = owner;

      const axis = (extra: Partial<uPlot.Axis>): uPlot.Axis => ({
        stroke: muted,
        grid: { stroke: line, width: 1 },
        ticks: { stroke: line, width: 1, size: 4 },
        font,
        labelFont,
        gap: 4,
        ...extra,
      });

      const opts: uPlot.Options = {
        width: w0,
        height: readyCore().plotHeight(w0, baseHeight),
        pxAlign: true,
        padding: [12, 14, 0, 0],
        scales: { x: { time: false }, y: { auto: true } },
        axes: [
          axis({ size: spec.xSize, space: spec.xSpace, ...(spec.titles ? { label: "step", labelSize: 22 } : {}) }),
          axis({
            size: spec.ySize,
            space: spec.ySpace,
            ...(spec.titles ? { label: metric, labelSize: 20 } : {}),
            values: (_u, splits) => formatTicks(splits),
          }),
        ],
        series: seriesOpts,
        legend: { show: false },
        cursor: {
          drag: { x: true, y: false, setScale: true },
          points: { size: (_u, i) => (owner[i - 1]?.main ? 10 : 0), width: 2, fill: surface },
        },
        hooks: {
          setCursor: [
            (u) => {
              const idx = u.cursor.idx;
              const left = u.cursor.left ?? -1;
              if (idx == null || left < 0) {
                hoverListenerRef.current?.(null);
                return;
              }
              const rows: Hover["rows"] = [];
              owner.forEach((o, k) => {
                const s = u.series[k + 1]!;
                const v = u.data[k + 1]![idx];
                if (o.main && s.show && v != null) rows.push({ label: String(s.label), color: String(s.stroke), value: v });
              });
              const offset = u.bbox.left / devicePixelRatio;
              hoverListenerRef.current?.(
                rows.length
                  ? {
                      step: u.data[0][idx]!,
                      left: left + offset,
                      top: (u.cursor.top ?? 0) + u.bbox.top / devicePixelRatio,
                      flip: left > u.bbox.width / devicePixelRatio / 2,
                      rows,
                    }
                  : null,
              );
            },
          ],
        },
      };

      plotRef.current?.destroy();
      plotRef.current = new UPlot(opts, data, el);

      resizeObserver = new ResizeObserver(() => {
        const w = el.clientWidth;
        if (w <= 0) return;
        const nextTier = readyCore().plotTier(w);
        if (tierRef.current !== null && nextTier !== tierRef.current) {
          tierRef.current = nextTier;
          setTierEpoch((n) => n + 1);
        } else {
          plotRef.current?.setSize({ width: w, height: readyCore().plotHeight(w, baseHeight) });
        }
        setWidth(w);
      });
      resizeObserver.observe(el);
    });

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      clearHover?.(null);
      plotRef.current?.destroy();
      plotRef.current = null;
    };
  }, [metric, baseHeight, prepared, smooth, keepPlot, tierEpoch]);

  useLayoutEffect(() => setFit((f) => (f.stats === 3 && f.names ? f : { stats: 3, names: true })), [width, prepared, stats]);
  useLayoutEffect(() => {
    const over = (el: HTMLElement | null) => !!el && el.scrollWidth > el.clientWidth + 1;
    if (fit.stats > 1 && over(statsRef.current)) setFit({ ...fit, stats: fit.stats - 1 });
    else if (fit.names && over(legendRef.current)) setFit({ ...fit, names: false });
  }, [fit, width, prepared, stats]);

  // A toggle flips series in place, so new data never brings a hidden run back.
  useEffect(() => {
    const u = plotRef.current;
    if (!u) return;
    ownerRef.current.forEach((o, k) => u.setSeries(k + 1, { show: !hidden.has(o.id) }));
  }, [hidden]);

  if (!prepared || !stats) return null;
  const wantLegend = showLegend ?? prepared.multi;
  const toggle = (id: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const downloadChartPng = () => {
    const src = containerRef.current?.querySelector("canvas");
    if (!src || !src.width || !src.height) return;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const pad = Math.round(20 * dpr);
    const titleH = Math.round(28 * dpr);
    const fontSize = Math.round(16 * dpr);
    const out = document.createElement("canvas");
    out.width = src.width + pad * 2;
    out.height = src.height + pad * 2 + titleH;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    const surface = readCssVar("--surface", "#ffffff");
    const text = readCssVar("--text", "#2b2924");
    ctx.fillStyle = surface;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.fillStyle = text;
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(metric, pad, pad + fontSize);
    ctx.drawImage(src, pad, pad + titleH);
    try {
      const dataUrl = out.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `${metric.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "chart"}.png`;
      a.click();
    } catch {
      // Ignore tainted canvas or serialization errors
    } finally {
      out.width = 0;
      out.height = 0;
    }
  };

  const smoothing = (
    <CardMenu
      label="Chart options"
      items={[
        {
          id: "smoothing",
          label: "Smoothing",
          onSelect: () => undefined,
          submenu: SMOOTHING.map((a) => ({
            id: `smooth-${a}`,
            label: `${a === smooth ? "✓ " : ""}${a === 0 ? "none" : `ema ${a}`}`,
            onSelect: () => setSmooth(a),
          })),
        },
        {
          id: "download-png",
          label: "Download PNG",
          onSelect: downloadChartPng,
        },
      ]}
    />
  );

  return (
    <EntityCard
      className="metric-chart"
      title={
        <>
          {metric.split(/(?<=[/_])/).map((part, i) => (
            <span key={i}>
              {i > 0 && <wbr />}
              {part}
            </span>
          ))}
          {note ? <span className="muted metric-chart-note">{note}</span> : null}
        </>
      }
      menu={smoothing}
      meta={
        <span className="metric-chart-stats" ref={statsRef}>
          <span>
            last <b>{readyCore().formatMetricValue(metric, stats.last)}</b>
          </span>
          {fit.stats >= 2 && (
            <span className="metric-chart-range">
              min <b>{readyCore().formatMetricValue(metric, stats.min)}</b>
            </span>
          )}
          {fit.stats >= 3 && (
            <span className="metric-chart-range">
              max <b>{readyCore().formatMetricValue(metric, stats.max)}</b>
            </span>
          )}
        </span>
      }
    >
      {wantLegend && (
        <div className="metric-chart-legend" role="group" aria-label="Runs" ref={legendRef} data-names={fit.names}>
          {prepared.runs.map((r) => (
            <Chip
              pressed={!hidden.has(r.id)}
              key={r.id}
              onClick={() => toggle(r.id)}
              title={`${r.label}: ${hidden.has(r.id) ? "show" : "hide"}`}
              aria-label={r.label}
            >
              <span className="metric-chart-swatch" style={{ background: r.color }} />
              {fit.names && <span className="metric-chart-run-label">{r.label}</span>}
            </Chip>
          ))}
        </div>
      )}
      <div className="metric-chart-plot-wrap">
        <div className="metric-chart-plot" ref={containerRef} role="img" aria-label={`${metric} over steps`} />
        <ChartHoverTooltip metric={metric} listenerRef={hoverListenerRef} />
      </div>
    </EntityCard>
  );
}
