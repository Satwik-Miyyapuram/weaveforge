"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PlanTimeline } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import { RowButton } from "@/components/controls";
import { useScreenActive } from "@/lib/hooks/use-screen-active";

/** A mark's width plus a little air, in px: nearer marks fold into one. */
const MARK_SPAN = 26;

/**
 * The plan in time: a track filled to today, a mark per dated milestone and
 * month ticks. Milestones due close together share one striped mark with a
 * count; pressing a mark jumps to its card.
 */
export function PlanTimelineBar({
  timeline,
  pct,
  onJump,
}: {
  timeline: PlanTimeline;
  pct: number;
  onJump: (milestoneId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  // A hidden bar is display:none and reads width 0; it re-measures once shown.
  const screenActive = useScreenActive();
  useEffect(() => {
    const el = ref.current;
    if (!el || !screenActive) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, [screenActive]);

  const clusters = useMemo(
    () => readyCore().clusterMarks(timeline.marks, width ? (MARK_SPAN / width) * 100 : 3),
    [timeline.marks, width],
  );

  return (
    <div ref={ref} className="plan-timeline">
      <div
        className="plan-track"
        role="progressbar"
        aria-label="Plan progress"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ width: `${timeline.today}%` }} />
      </div>
      <span className="plan-today" style={{ left: `${timeline.today}%` }}>
        <em>Today</em>
      </span>
      {clusters.map((c) => {
        const names = c.marks.map((m) => `${m.title} (${readyCore().enumLabel("milestoneStatus", m.status)})`);
        return (
          <span key={c.marks[0]!.id} className="plan-mark-slot" style={{ left: `${c.at}%` }}>
            <RowButton title={names.join("\n")} aria-label={`Go to ${names.join(", ")}`} onClick={() => onJump(c.marks[0]!.id)}>
              <span className="plan-mark">
                {c.marks.map((m) => (
                  <span key={m.id} className={`plan-mark--${m.status}`} data-status={m.status} />
                ))}
                {c.marks.length > 1 && <b className="plan-mark-count">{c.marks.length}</b>}
              </span>
            </RowButton>
          </span>
        );
      })}
      <div className="plan-months" aria-hidden>
        {timeline.months.map((mo: PlanTimeline["months"][number]) => (
          <span key={`${mo.label}-${mo.at}`} style={{ left: `${mo.at}%` }}>{mo.label}</span>
        ))}
      </div>
    </div>
  );
}
