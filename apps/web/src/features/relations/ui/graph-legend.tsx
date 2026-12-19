"use client";

import { useState } from "react";
import { type GraphViewSettings, type RelationType } from "@weaveforge/core";
import { NODE_COLOR_LABELS, useGraphColours } from "./graph-colours";
import { FoldButton } from "@/components/controls";
import { readyCore } from "@/lib/rust-core";

/** Modes that colour every node from the whole graph; kinds then show by shape alone. */
const GRAPH_WIDE = new Set(["year", "degree", "cluster", "groups"]);

const RAMP_ENDS: Record<string, [string, string]> = {
  year: ["older", "newer"],
  degree: ["few links", "many links"],
};

type Shape = "circle" | "square" | "diamond" | "round" | "ring";

/** A node swatch in the shape the canvas draws for that kind, in every theme. */
function NodeSwatch({ shape, colour }: { shape: Shape; colour?: string }) {
  return <span className={`legend-node legend-node--${shape}`} style={colour ? { background: colour, color: colour } : undefined} />;
}

/** The mock's legend: a row of chips in the canvas's corner; status chips are filled in the node colour. */
export function GraphLegendChips({
  settings,
}: {
  settings: Pick<GraphViewSettings, "colorBy" | "nodePalette" | "nodeColors" | "colorGroups">;
}) {
  const { byKey } = useGraphColours(settings);
  const wide = GRAPH_WIDE.has(settings.colorBy);
  return (
    <div className="graph-legend-chips" aria-label="Legend">
      {settings.colorBy === "status" ? (
        (["read", "reading", "to_read", "skimmed"] as const).map((k) => (
          <span key={k} className="legend-item legend-chip" style={{ background: byKey[k] }}>{NODE_COLOR_LABELS[k]}</span>
        ))
      ) : (
        <span className="legend-item"><NodeSwatch shape="circle" colour={wide ? undefined : byKey.paper} /> Paper</span>
      )}
      <span className="legend-item legend-key"><NodeSwatch shape="round" colour={wide ? undefined : byKey.note} /> Note</span>
    </div>
  );
}

/** Collapsible legend for the graph view: node shapes and colours, then edges. */
export function GraphLegend({
  settings,
}: {
  settings: Pick<GraphViewSettings, "showConcepts" | "colorBy" | "nodePalette" | "nodeColors" | "colorGroups">;
}) {
  const showConcepts = settings.showConcepts;
  const { byKey } = useGraphColours(settings);
  const [open, setOpen] = useState(false);
  const wide = GRAPH_WIDE.has(settings.colorBy);
  return (
    <div className="graph-legend-wrap">
      <FoldButton expanded={open} onClick={() => setOpen((v) => !v)}>
        Legend
      </FoldButton>
      {open && (
        <div className="graph-legend card">
          <div className="graph-legend-group">
            <span className="muted graph-legend-heading">Nodes</span>
            {settings.colorBy === "status" ? (
              (["to_read", "reading", "read", "skimmed"] as const).map((k) => (
                <span key={k} className="legend-item"><NodeSwatch shape="circle" colour={byKey[k]} /> {NODE_COLOR_LABELS[k].toLowerCase()} paper</span>
              ))
            ) : settings.colorBy === "type" ? (
              <span className="legend-item"><NodeSwatch shape="circle" colour={byKey.paper} /> paper</span>
            ) : (
              <span className="legend-item"><NodeSwatch shape="circle" /> paper{wide ? "" : `, by ${settings.colorBy}`}</span>
            )}
            <span className="legend-item"><NodeSwatch shape="round" colour={wide ? undefined : byKey.note} /> note</span>
            <span className="legend-item"><NodeSwatch shape="diamond" colour={wide ? undefined : byKey.report} /> report</span>
            <span className="legend-item"><NodeSwatch shape="ring" colour={wide ? undefined : byKey.experiment} /> experiment</span>
          </div>
          {wide && (
            <div className="graph-legend-group">
              <span className="muted graph-legend-heading">Colour</span>
              {RAMP_ENDS[settings.colorBy] && (
                <span className="legend-item legend-ramp-row">
                  {RAMP_ENDS[settings.colorBy]![0]}
                  <span className="legend-ramp" style={{ background: readyCore().graphPalette().rampGradient }} />
                  {RAMP_ENDS[settings.colorBy]![1]}
                </span>
              )}
              {settings.colorBy === "cluster" && (
                <span className="legend-item">
                  {readyCore().graphPalette().cluster.slice(0, 5).map((c) => <span key={c} className="legend-swatch legend-dot" style={{ background: c }} />)}
                  one colour per linked cluster
                </span>
              )}
              {settings.colorBy === "groups" && settings.colorGroups.map((g, i) => (
                <span key={i} className="legend-item"><span className="legend-swatch legend-dot" style={{ background: g.color }} /> {g.query || "(empty rule)"}</span>
              ))}
              <span className="legend-item">
                <span className="legend-swatch legend-dot" style={{ background: readyCore().graphPalette().uncoloured }} />
                {settings.colorBy === "year" ? "no year" : settings.colorBy === "groups" ? "no match" : settings.colorBy === "cluster" ? "unlinked" : "no links"}
              </span>
            </div>
          )}
          <div className="graph-legend-group">
            <span className="muted graph-legend-heading">Relations</span>
            {readyCore().RELATION_TYPES.map((t) => (
              <span key={t} className="legend-item">
                <span className="legend-swatch" style={{ background: readyCore().graphPalette().relation[t as RelationType] }} />
                {readyCore().enumLabel("relation", t)}
              </span>
            ))}
          </div>
          {showConcepts && (
            <div className="graph-legend-group">
              <span className="muted graph-legend-heading">Concepts</span>
              <span className="legend-item"><NodeSwatch shape="square" /> #tag node</span>
              <span className="legend-item"><span className="legend-swatch legend-concept" /> item ↔ concept</span>
            </div>
          )}
          <div className="graph-legend-group">
            <span className="muted graph-legend-heading">Links</span>
            <span className="legend-item"><span className="legend-swatch" style={{ background: readyCore().graphPalette().wikilink }} /> [[wikilink]]</span>
            <span className="legend-item"><span className="legend-swatch" style={{ background: readyCore().graphPalette().experimentLink }} /> experiment → paper</span>
          </div>
        </div>
      )}
    </div>
  );
}
