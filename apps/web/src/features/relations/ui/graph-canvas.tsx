"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type {
  GraphViewSettings,
  Paper,
  PaperRelation,
  ReadingList,
  ReportSection,
  VaultPage,
} from "@weaveforge/core";
import type { GLink, GNode, GraphBuildExperiment } from "@weaveforge/wasm";
import { readyCore } from "@/lib/rust-core";
import { Button } from "@/components/button";
import { EdgeDetailPopover } from "./graph-side-panel";
import {
  type FgHandle,
  fitGraphView,
  mergeSimNodes,
  useEscapeToClear,
  useFollowSeed,
  usePauseWhileHidden,
} from "./graph-canvas-hooks";
import { useGraphColours } from "./graph-colours";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { paintStamp, paintStampLabel, shapeHalf, stampRadius, textWidth } from "./graph-stamp";
import { useGraphCanvasSize } from "./use-graph-canvas-size";
import { useGraphHover } from "./use-graph-hover";
import { rememberPositions, seedNodePositions } from "./graph-position-cache";
import { lastBuild, reuseLast } from "./reuse-last";
import { filterLocal } from "./local-filter";
import { registerSessionReset } from "@/lib/cache/parts";
import { useHeldWhileHidden } from "@/lib/hooks/use-released-while-hidden";

// Wrapper forwards the ref through an `innerRef` prop because next/dynamic's
// LoadableComponent drops a real `ref`, which would null out fgRef and silently
// disable d3Force/forceCollide/autoFit/refresh.
const ForceGraph2D = dynamic(() => import("./force-graph-2d"), { ssr: false });

let forcesPromise: Promise<[typeof import("d3-force"), typeof import("./graph-gravity")]> | null = null;
function loadGraphForces() {
  forcesPromise ??= Promise.all([import("d3-force"), import("./graph-gravity")]);
  return forcesPromise;
}

const FG = ForceGraph2D as unknown as React.ComponentType<
  Record<string, unknown> & { innerRef?: React.Ref<FgHandle> }
>;

const DIM = "rgba(140, 133, 124, 0.12)";

// A graph that starts from remembered positions only has to settle, so it cools
// faster. Laying out from scratch keeps the full schedule.
const SETTLED_START = { alphaDecay: 0.08, cooldownTicks: 90 };
const COLD_START = { alphaDecay: 0.028, cooldownTicks: 300 };
/** The last graph build, reused when the graph remounts with the same items. */
const graphBuild = lastBuild<ReturnType<ReturnType<typeof readyCore>["buildGraphData"]>>();
registerSessionReset(() => {
  graphBuild.args = null;
  graphBuild.result = undefined;
});

export function GraphCanvas({
  papers,
  notes,
  sections = [],
  relations,
  experiments = [],
  settings,
  membership,
  lists,
  fill = false,
  fitRequest = 0,
  selectedNodeId = null,
  localSeed,
  localDepth,
  pinned,
  onPinToggle,
  onNodeClick,
  onTagToPapers,
  onTagToNotes,
  onRefresh,
  projectId,
  onShowUnlinked,
}: {
  papers: Paper[];
  notes: VaultPage[];
  sections?: ReportSection[];
  relations: PaperRelation[];
  /** Runs to draw, each attached to the paper it tests. See `GraphBuildExperiment`. */
  experiments?: GraphBuildExperiment[];
  settings: GraphViewSettings;
  membership: Map<string, Set<string>>;
  lists: ReadingList[];
  fill?: boolean;
  /** Each bump re-frames the whole graph, taking the camera back from the user. */
  fitRequest?: number;
  /** Currently inspected node ID; keeps its 1-hop neighborhood lit after pointer leaves (GRAPH-1). */
  selectedNodeId?: string | null;
  localSeed: string | null;
  localDepth: number;
  pinned: Map<string, { x: number; y: number }>;
  onPinToggle: (id: string, pos: { x: number; y: number } | null) => void;
  onNodeClick?: (node: GNode) => void;
  onTagToPapers?: (map: Map<string, string[]>) => void;
  onTagToNotes?: (map: Map<string, string[]>) => void;
  onRefresh?: () => void;
  /** Keys the remembered node positions, so each project settles from its own layout. */
  projectId?: string | null;
  /** Turns off "Hide unlinked items", offered when that box hides every node. */
  onShowUnlinked?: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const keepGraph = useHeldWhileHidden();
  const projectIdRef = useRef(projectId ?? "");
  projectIdRef.current = projectId ?? "";
  const fgRef = useRef<FgHandle | null>(null);
  // ForceGraph2D is lazy-loaded (next/dynamic), so it mounts *after* this
  // component's effects first run — at which point fgRef.current is still null.
  // A plain ref never notifies us when the instance finally attaches, so the
  // effect that installs forceCollide / autoFit would early-return once and
  // never re-run, leaving nodes overlapping and unclickable. A callback ref
  // bumps state the moment the handle arrives, re-running those effects.
  const [fgReady, setFgReady] = useState(0);
  const setFgHandle = useCallback((inst: FgHandle | null) => {
    const had = fgRef.current;
    fgRef.current = inst;
    if (inst && !had) setFgReady((n) => n + 1);
  }, []);
  const { width, height } = useGraphCanvasSize(wrapRef, fill);
  const { hoverRef, linkTooltip, setHoverNode, setHoverLink } = useGraphHover(wrapRef, fgRef);
  const simNodesRef = useRef<Map<string, GNode>>(new Map());
  const dataRef = useRef<{ nodes: GNode[]; links: GLink[] }>({ nodes: [], links: [] });
  const topologyRef = useRef("");
  /** Follow the layout with the camera until the user navigates on their own. */
  const autoFitRef = useRef(true);
  const zoomKRef = useRef(1);
  // Spatial grid of bounding boxes of labels already drawn this frame (graph
  // space, cell size 96). Used to suppress overlapping labels in O(1) amortized
  // time so dense clusters stay readable. Reset each frame in onRenderFramePre.
  const labelGridRef = useRef<Map<string, { x1: number; y1: number; x2: number; y2: number }[]>>(new Map());
  const [selectedEdge, setSelectedEdge] = useState<{ edge: PaperRelation; x: number; y: number } | null>(null);

  const closeEdge = useCallback(() => setSelectedEdge(null), [setSelectedEdge]);
  useEscapeToClear(selectedEdge !== null, closeEdge);

  const autoFit = useCallback((ms = 0) => {
    const fg = fgRef.current;
    if (!fg || !autoFitRef.current) return;
    fitGraphView(fg, dataRef.current.nodes, width, height, ms);
  }, [width, height]);

  // Keep the whole graph in view while the container resizes, until the user
  // takes over. Also fires once the lazy FG instance attaches (fgReady).
  useEffect(() => { autoFit(); }, [autoFit, fgReady]);

  useEffect(() => {
    if (!fitRequest) return;
    autoFitRef.current = true;
    autoFit(400);
    // Only a new request re-frames; a resize already refits through the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest]);

  // Manual pan/zoom/drag hands camera control to the user.
  const stopAutoFit = useCallback(() => { autoFitRef.current = false; }, []);

  useEffect(() => {
    const fg = fgRef.current;
    if (!fg?.d3Force) return;
    let active = true;
    fg.d3Force("charge")?.strength?.(settings.chargeStrength);
    fg.d3Force("link")?.distance?.(settings.linkDistance);
    const center = settings.layout === "timeline" ? settings.centerStrength * 0.2 : settings.centerStrength;
    fg.d3Force("center")?.strength?.(center);
    void loadGraphForces().then(([, { setGravity }]) => {
      if (!active || fgRef.current !== fg) return;
      setGravity((name, force) => fg.d3Force?.(name, force), center);
      // Re-energise so the new forces take effect immediately. Reheating only
      // raises alpha — nodes keep their current positions and re-settle from
      // there, rather than snapping back to the centre.
      fg.d3ReheatSimulation?.();
    });
    return () => {
      active = false;
    };
  }, [settings.chargeStrength, settings.linkDistance, settings.centerStrength, settings.layout, fgReady]);

  // Rebuild graph data only when a field buildGraphData actually reads changes.
  // Depending on the whole `settings` object rebuilt the node array whenever a
  // physics slider (charge/link/center strength) moved, which handed
  // react-force-graph a fresh graphData and re-initialised the simulation from
  // the centre — losing the current layout. Those forces are applied live via
  // the d3Force effect instead, so they must NOT rebuild the data.
  const { data: rawData, neighbors, tagToPapers, tagToNotes } = useMemo(() => {
    const args = [papers, relations, settings, membership, lists, notes, sections, experiments] as const;
    return reuseLast(graphBuild, args, () =>
      readyCore().buildGraphData(papers, relations, settings, membership, lists, notes, sections, experiments),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    papers, relations, membership, lists, notes, sections, experiments,
    settings.edgeMode, settings.relationTypes, settings.showConcepts,
    settings.minConceptDegree, settings.showConceptCooccurrence, settings.hideOrphans,
    settings.nodeSize, settings.linkThickness, settings.showAutoStyle,
    settings.colorBy, settings.colorGroups, settings.groupBy, settings.includeListsAsConcepts,
  ]);

  useEffect(() => {
    onTagToPapers?.(tagToPapers);
  }, [tagToPapers, onTagToPapers]);

  useEffect(() => {
    onTagToNotes?.(tagToNotes);
  }, [tagToNotes, onTagToNotes]);

  const localSet = useMemo(
    () => readyCore().localSubgraph(localSeed, localDepth, neighbors),
    [localSeed, localDepth, neighbors],
  );

  const topologyKey = useMemo(
    () => readyCore().graphTopologyKey(filterLocal(rawData.nodes, rawData.links, localSet), localSeed, localDepth),
    [rawData, localSet, localSeed, localDepth],
  );

  const laneX = useMemo(() => readyCore().timelineLaneX(settings.layout, rawData.nodes), [settings.layout, rawData.nodes]);

  const data = useMemo(() => {
    const filtered = filterLocal(rawData.nodes, rawData.links, localSet);
    const nodes = mergeSimNodes(filtered.nodes, simNodesRef.current, pinned, laneX);
    // Nodes start at their remembered settled positions, the rest on a ring.
    const settledStart = seedNodePositions(projectId ?? "", nodes);
    const links = readyCore().cloneLinks(filtered.links);
    return { nodes, links, settledStart };
  }, [rawData, localSet, pinned, laneX, projectId]);

  dataRef.current = data;

  // Keep the last settled layout when the canvas unmounts mid-simulation.
  useEffect(() => () => rememberPositions(projectIdRef.current, dataRef.current.nodes), []);

  // When hidden in KeepAliveRoute past the grace window, save positions, drop the cached
  // graph build, and zero the live force-graph canvas surfaces immediately on detachment.
  useEffect(() => {
    if (!keepGraph) {
      rememberPositions(projectIdRef.current, dataRef.current.nodes);
      graphBuild.args = null;
      graphBuild.result = undefined;
      return;
    }
    const canvases = Array.from(wrapRef.current?.querySelectorAll("canvas") ?? []);
    return () => {
      for (const canvas of canvases) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [keepGraph, fgReady]);

  // An unmounted force-graph canvas keeps its pixels until GC unless they are dropped here.
  useEffect(() => {
    const wrap = wrapRef.current;
    return () => {
      wrap?.querySelectorAll("canvas").forEach((canvas) => {
        canvas.width = 0;
        canvas.height = 0;
      });
    };
  }, []);

  const colours = useGraphColours(settings);
  const stampOn = colours.stamp != null;
  const fontFamilyRef = useRef("sans-serif");
  useEffect(() => {
    const css = typeof window !== "undefined" ? getComputedStyle(document.documentElement) : null;
    fontFamilyRef.current = css?.getPropertyValue("--font").trim() || "sans-serif";
    fgRef.current?.refresh?.();
  }, [colours]);

  // Restart simulation when graph topology changes; refresh canvas on visual-only changes.
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    let active = true;
    // Keep nodes from piling on top of each other. Overlapping nodes share the
    // same pixels in the pointer buffer, so only the top one stays clickable —
    // spacing them by a hair more than their hit radius keeps every node
    // reachable, including after the user drags things around.
    const topologyChanged = topologyRef.current !== topologyKey;
    topologyRef.current = topologyKey;
    if (topologyChanged) {
      autoFitRef.current = true;
      fg.d3ReheatSimulation?.();
      autoFit();
    }
    fg.refresh?.();
    void loadGraphForces().then(([{ forceCollide }]) => {
      if (!active || fgRef.current !== fg) return;
      fg.d3Force?.(
        "collide",
        forceCollide<GNode>().radius((n) => (stampOn ? stampRadius(Math.max(3, n.val ?? 0)) : Math.max(3, n.val ?? 0)) + 3).strength(0.9),
      );
      if (topologyChanged) fg.d3ReheatSimulation?.();
      fg.refresh?.();
    });
    return () => {
      active = false;
    };
  }, [data, topologyKey, autoFit, fgReady, stampOn]);

  useEffect(() => {
    fgRef.current?.refresh?.();
  }, [settings.searchQuery, settings.textFadeThreshold, pinned]);

  const match = useScreenSearch(settings.searchQuery, "paper", "note", "section", "experiment");
  const searchHits = useMemo(
    () => (settings.searchQuery.trim() ? new Set(match(data.nodes, (n) => n.id, (n) => n.label).map((n) => n.id)) : null),
    [data.nodes, settings.searchQuery, match],
  );

  const isSearchHit = (id: string) => !searchHits || searchHits.has(id);

  /**
   * What stays lit while the pointer is on a node.
   *
   * The complaint that sends people away from a graph like this one is that a
   * few hundred papers become an unreadable cloud — every node touching every
   * other, and no way to answer "what is this one actually connected to?"
   * without dragging it out of the crowd. Hovering answers it directly: the
   * node and everything one hop from it keep their colour, and the rest of the
   * graph drops back far enough to read the shape through.
   *
   * `neighbors` is built once alongside the graph data, so this is a map
   * lookup per hover rather than a walk over every link. That distinction
   * matters on a dense graph, where the obvious implementation runs the whole
   * edge list on every mousemove.
   */
  const lit = useCallback(
    (id: string): boolean => {
      const active = hoverRef.current.nodeId ?? selectedNodeId;
      if (!active) return true;
      if (id === active) return true;
      return neighbors.get(active)?.has(id) ?? false;
    },
    [neighbors, hoverRef, selectedNodeId],
  );

  /** A link survives the hover/selection dim only if it is one of the active node's own. */
  const linkLit = useCallback((l: GLink): boolean => {
    const active = hoverRef.current.nodeId ?? selectedNodeId;
    if (!active) return true;
    const src = readyCore().linkNodeId(l.source);
    const tgt = readyCore().linkNodeId(l.target);
    return src === active || tgt === active;
  }, [hoverRef, selectedNodeId]);

  // The stamp's outline eats into a small shape, so the brutal themes draw
  // every node a size up; hit areas and labels follow the drawn size.
  const rawNodeR = useCallback(
    (n: GNode) => (stampOn ? stampRadius(Math.max(3, n.val ?? 0)) : Math.max(3, n.val ?? 0)),
    [stampOn],
  );

  const sizeOf = useCallback(
    (n: GNode, zoom = zoomKRef.current || 1) =>
      readyCore().nodeSize(rawNodeR(n), zoom, settings.boundedZoomScale !== false),
    [rawNodeR, settings.boundedZoomScale],
  );
  const nodeR = useCallback((n: GNode, zoom?: number) => sizeOf(n, zoom).r, [sizeOf]);
  // The hit area is the drawn shape and its outline, so neighbours don't steal clicks.
  const hoverR = useCallback((n: GNode) => sizeOf(n).hit, [sizeOf]);

  const labelVisible = useCallback(
    (node: GNode) =>
      (!searchHits || searchHits.has(node.id)) &&
      (node.kind === "tag" ||
        node.id === hoverRef.current.nodeId ||
        zoomKRef.current > settings.textFadeThreshold),
    [settings.textFadeThreshold, searchHits, hoverRef],
  );

  /** Outlines a node's shape — the same per kind in every theme. */
  const traceShape = useCallback(
    (node: GNode, ctx: CanvasRenderingContext2D, radius: number, dx = 0, dy = 0) => {
      ctx.beginPath();
      const r = shapeHalf(node.kind, radius);
      const x = (node.x ?? 0) + dx;
      const y = (node.y ?? 0) + dy;
      if (node.kind === "tag") {
        ctx.rect(x - r, y - r, r * 2, r * 2);
      } else if (node.kind === "note") {
        if (typeof ctx.roundRect === "function") {
          ctx.roundRect(x - r, y - r, r * 2, r * 2, 3);
        } else {
          ctx.rect(x - r, y - r, r * 2, r * 2);
        }
      } else if (node.kind === "report") {
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
      } else {
        ctx.arc(x, y, r, 0, 2 * Math.PI);
      }
    },
    [],
  );

  const paintShape = useCallback(
    (node: GNode, ctx: CanvasRenderingContext2D, fillColor: string, r = nodeR(node)) => {
      traceShape(node, ctx, r);
      ctx.fillStyle = fillColor;
      ctx.fill();
    },
    [traceShape, nodeR],
  );

  const relationById = useMemo(() => new Map(relations.map((e) => [e.id, e])), [relations]);

  // Link hit areas paint every frame; a map keeps each lookup O(1).
  const nodeById = useMemo(() => new Map(data.nodes.map((n) => [n.id, n])), [data.nodes]);
  const resolveGraphNode = useCallback(
    (ref: string | GNode): GNode | undefined => nodeById.get(readyCore().linkNodeId(ref)),
    [nodeById],
  );

  // The hit target is the node's own shape only. Painting the wide label
  // rectangle as a hit area let neighbouring labels overlap and cover adjacent
  // nodes' circles, making those nodes unclickable.
  const paintNodeHitArea = useCallback(
    (node: GNode, color: string, ctx: CanvasRenderingContext2D) => {
      paintShape(node, ctx, color, hoverR(node));
    },
    [hoverR, paintShape],
  );

  const paintLinkHitArea = useCallback((link: GLink, color: string, ctx: CanvasRenderingContext2D) => {
    const src = resolveGraphNode(link.source as string | GNode);
    const tgt = resolveGraphNode(link.target as string | GNode);
    if (!src || !tgt || src.x == null || src.y == null || tgt.x == null || tgt.y == null) return;
    const sx = src.x;
    const sy = src.y;
    const tx = tgt.x;
    const ty = tgt.y;
    // Keep the hit stroke close to the drawn width so bundled edges meeting at
    // a shared node don't overlap and overwrite each other in the pointer
    // buffer, which would leave only the last-painted edge clickable.
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2.5, (link.width ?? 0) * 2.5);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    if (link.kind === "rel") {
      const mx = (sx + tx) / 2;
      const my = (sy + ty) / 2;
      const dx = tx - sx;
      const dy = ty - sy;
      const dist = Math.hypot(dx, dy) || 1;
      const bend = 0.18 * dist;
      ctx.quadraticCurveTo(mx + (-dy / dist) * bend, my + (dx / dist) * bend, tx, ty);
    } else {
      ctx.lineTo(tx, ty);
    }
    ctx.stroke();
  }, [resolveGraphNode]);

  const handleNodeClick = useCallback(
    (node: GNode, ev: MouseEvent) => {
      if (ev.detail === 2 && node.x != null && node.y != null) {
        onPinToggle(node.id, pinned.has(node.id) ? null : { x: node.x, y: node.y });
        return;
      }
      onNodeClick?.(node);
    },
    [onNodeClick, onPinToggle, pinned],
  );

  const handleNodeContext = useCallback((node: GNode, ev: MouseEvent) => {
    ev.preventDefault();
    if (node.x == null || node.y == null) return;
    onPinToggle(node.id, { x: node.x, y: node.y });
  }, [onPinToggle]);

  const handleLinkClick = useCallback(
    (link: GLink, ev: MouseEvent) => {
      if (link.kind === "rel" && link.relationId) {
        const edge = relationById.get(link.relationId);
        if (edge) {
          setSelectedEdge({ edge, x: ev.clientX, y: ev.clientY });
          return;
        }
      }
      const src = resolveGraphNode(link.source as string | GNode);
      const tgt = resolveGraphNode(link.target as string | GNode);
      const pick = tgt?.kind === "tag" ? tgt : src?.kind === "tag" ? src : tgt ?? src;
      if (pick) handleNodeClick(pick, ev);
    },
    [relationById, resolveGraphNode, handleNodeClick, setSelectedEdge],
  );

  const centerOnSearch = useCallback(() => {
    if (!searchHits || searchHits.size === 0) return;
    const first = data.nodes.find((n) => searchHits.has(n.id));
    if (first?.x != null && first?.y != null) {
      autoFitRef.current = false;
      fgRef.current?.centerAt?.(first.x, first.y, 400);
      fgRef.current?.zoom?.(1.2, 400);
    }
  }, [searchHits, data.nodes]);

  useEffect(() => {
    if (searchHits && searchHits.size > 0) centerOnSearch();
  }, [searchHits, centerOnSearch]);

  useFollowSeed(localSeed, data.nodes, fgRef, autoFitRef);
  usePauseWhileHidden(fgRef, fgReady);

  // warmupTicks stays 0: the library would otherwise run its ticks synchronously
  // before the first paint. Its own animation frames run the layout after it.
  return (
    <div
      className={`graph-wrap${fill ? " fill" : ""}`}
      ref={wrapRef}
      onPointerDownCapture={stopAutoFit}
      onWheelCapture={stopAutoFit}
    >
      {keepGraph && <FG
        innerRef={setFgHandle}
        graphData={data}
        nodeId="id"
        width={width}
        height={height}
        backgroundColor="transparent"
        nodeRelSize={4}
        nodeVal={(n: GNode) => n.val}
        cooldownTicks={data.settledStart ? SETTLED_START.cooldownTicks : COLD_START.cooldownTicks}
        warmupTicks={0}
        d3VelocityDecay={0.35}
        d3AlphaDecay={data.settledStart ? SETTLED_START.alphaDecay : COLD_START.alphaDecay}
        d3AlphaMin={0.001}
        autoPauseRedraw={false}
        enableNodeDrag={true}
        linkHoverPrecision={6}
        onZoom={(t: { k: number }) => { zoomKRef.current = t.k; }}
        onEngineTick={() => autoFit()}
        onEngineStop={() => {
          rememberPositions(projectIdRef.current, dataRef.current.nodes);
          autoFit(400);
        }}
        onNodeHover={(n: GNode | null) => setHoverNode(n?.id ?? null)}
        onLinkHover={(l: GLink | null) => setHoverLink(l)}
        onNodeClick={handleNodeClick}
        onNodeRightClick={handleNodeContext}
        onLinkClick={handleLinkClick}
        linkColor={(l: GLink) => {
          if (searchHits && searchHits.size > 0) {
            const src = readyCore().linkNodeId(l.source);
            const tgt = readyCore().linkNodeId(l.target);
            if (!searchHits.has(src) || !searchHits.has(tgt)) return DIM;
          }
          if (!linkLit(l)) return DIM;
          return l.color;
        }}
        linkWidth={(l: GLink) => {
          const hl = hoverRef.current.link;
          return hl?.id === l.id ? (l.width ?? 0) * 1.4 : (l.width ?? 0);
        }}
        linkLineDash={(l: GLink) => (l.dashed ? [4, 3] : undefined)}
        linkCurvature={(l: GLink) => (l.kind === "rel" ? 0.18 : 0.06)}
        linkDirectionalArrowLength={(l: GLink) => (l.kind === "rel" ? 2.6 : 0)}
        linkDirectionalArrowRelPos={1}
        linkPointerAreaPaint={(link: GLink, color: string, ctx: CanvasRenderingContext2D) =>
          paintLinkHitArea(link, color, ctx)}
        nodePointerAreaPaint={(node: GNode, color: string, ctx: CanvasRenderingContext2D) =>
          paintNodeHitArea(node, color, ctx)}
        onRenderFramePre={() => { labelGridRef.current.clear(); }}
        nodeCanvasObjectMode={() => "replace"}
        nodeCanvasObject={(node: GNode, ctx: CanvasRenderingContext2D, zoom: number) => {
          zoomKRef.current = zoom;
          const size = sizeOf(node, zoom);
          const r = size.r;
          // Two independent reasons to fade: the search has excluded it, or a
          // hover elsewhere has. Kept distinct so a node one hop from the
          // pointer still dims when the search has ruled it out.
          const dimmed = !isSearchHit(node.id) || !lit(node.id);
          ctx.globalAlpha = dimmed ? 0.12 : 1;
          const fill = colours.fills.get(node.color) ?? node.color;
          if (colours.stamp) {
            paintStamp(ctx, node, size, colours.stamp, fill, (dx, dy, radius) => traceShape(node, ctx, radius, dx, dy));
          } else {
            paintShape(node, ctx, fill, r);
            if (node.kind === "experiment") {
              traceShape(node, ctx, r + size.line * 1.2);
              ctx.strokeStyle = fill;
              ctx.lineWidth = size.line * 0.6;
              ctx.stroke();
            }
          }
          if (labelVisible(node)) {
            const label = node.label.length > 28 ? `${node.label.slice(0, 27)}…` : node.label;
            const labelBox = readyCore().labelSize(node.kind, zoom, settings.boundedZoomScale !== false);
            const { font: fontSize, gap } = labelBox;
            const fontFamily = fontFamilyRef.current;
            ctx.font = colours.stamp ? `700 ${fontSize}px ${fontFamily}` : `${fontSize}px ${fontFamily}`;
            const lx = node.x ?? 0;
            const ly = (node.y ?? 0) - r - gap - fontSize * 0.4;
            const w = textWidth(ctx, label) + (colours.stamp ? fontSize : 0);
            const box = { x1: lx - w / 2, y1: ly - fontSize, x2: lx + w / 2, y2: ly + labelBox.line };
            // The hovered node and tags always win; everything else yields to a
            // label already placed on the same pixels this frame.
            const priority = node.kind === "tag" || node.id === hoverRef.current.nodeId;
            const CELL = 96;
            const gx1 = Math.floor(box.x1 / CELL);
            const gx2 = Math.floor(box.x2 / CELL);
            const gy1 = Math.floor(box.y1 / CELL);
            const gy2 = Math.floor(box.y2 / CELL);
            let clash = false;
            if (!priority) {
              outer: for (let gx = gx1; gx <= gx2; gx++) {
                for (let gy = gy1; gy <= gy2; gy++) {
                  const bucket = labelGridRef.current.get(`${gx},${gy}`);
                  if (!bucket) continue;
                  for (const b of bucket) {
                    if (box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1) {
                      clash = true;
                      break outer;
                    }
                  }
                }
              }
            }
            if (!clash) {
              for (let gx = gx1; gx <= gx2; gx++) {
                for (let gy = gy1; gy <= gy2; gy++) {
                  const key = `${gx},${gy}`;
                  let bucket = labelGridRef.current.get(key);
                  if (!bucket) {
                    bucket = [];
                    labelGridRef.current.set(key, bucket);
                  }
                  bucket.push(box);
                }
              }
              // Follows the node. A label at full strength over a node faded
              // to a tenth reads as the one thing on screen worth looking at,
              // which is the opposite of what the dim is for.
              ctx.globalAlpha = dimmed ? 0.12 : 1;
              if (colours.stamp) {
                paintStampLabel(ctx, label, lx, ly, labelBox, colours.stamp);
              } else {
                ctx.fillStyle = colours.text;
                ctx.textAlign = "center";
                ctx.fillText(label, lx, ly);
              }
            }
          }
          if (pinned.has(node.id)) {
            traceShape(node, ctx, r);
            ctx.strokeStyle = colours.text;
            ctx.lineWidth = size.line * 0.6;
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }}
      />}
      {rawData.nodes.length === 0 && settings.hideOrphans && onShowUnlinked && (
        <div className="graph-hidden-hint" role="status">
          <p>Items with no links are hidden.</p>
          <Button onClick={onShowUnlinked}>Show unlinked items</Button>
        </div>
      )}
      {linkTooltip?.relation && (
        <div className="graph-link-tooltip" role="tooltip">
          {readyCore().enumLabel("relation", linkTooltip.relation)}
          {linkTooltip.sourceKind === "auto" && " (auto)"}
        </div>
      )}
      {selectedEdge && (
        <EdgeDetailPopover
          edge={selectedEdge.edge}
          papers={papers}
          position={selectedEdge}
          onClose={() => setSelectedEdge(null)}
          onDeleted={() => onRefresh?.()}
        />
      )}
    </div>
  );
}
