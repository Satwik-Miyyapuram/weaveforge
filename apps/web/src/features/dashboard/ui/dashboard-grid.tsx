"use client";

import Link from "next/link";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Layout, ResponsiveLayouts } from "react-grid-layout/legacy";
import { Responsive } from "react-grid-layout/legacy";
import "react-grid-layout/css/styles.css";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import "react-resizable/css/styles.css";

import {
  cardLimits,
  compactLayoutVertical,
  fitMaxHeights,
  getCardDef,
  isStatCard,
  layoutFloors,
  normalizeLayoutItem,
  normalizeSmLayout,
} from "../application/parts";
import { DESKTOP_BREAKPOINT_PX } from "@/lib/parts";
import { getRglBreakpoint } from "@/lib/hooks/use-layout-breakpoint";
import type { DashboardLayout, DashboardLayoutItem, Member } from "@weaveforge/core";
import { readyCore } from "@/lib/rust-core";
import { DashboardCardBody } from "./cards/dashboard-card-body";
import { cardHead } from "./cards/card-renderers";
import type { DashboardStats, SupervisionStats } from "../application/parts";
import { GripIcon } from "@/components/view-icons";
import { CardMenu } from "@/components/card-menu";
import { CARD_SIZES, snapWidth } from "../application/card-size";
import { ScreenLoader } from "@/components/weaveforge-loader";

const BREAKPOINTS = { lg: DESKTOP_BREAKPOINT_PX, sm: 0 };
const COLS = { lg: 12, sm: 4 };
const ROW_HEIGHT = { lg: 48, sm: 48 };
const GRID_MARGIN = { lg: 8, sm: 8 };

/** Match --layout-duration in styles/base.css */
const LAYOUT_TRANSITION_MS = 280;
const CARD_ENTER_MS = 160;

/** The layout as viewed: list cards take the rows they measured (Rust `dashboard::fit`). */
function fitLayoutToContent(items: DashboardLayoutItem[], measured: ReadonlyMap<string, number>): DashboardLayoutItem[] {
  return readyCore().fitLayoutToContent(items, measured, fitMaxHeights()) as DashboardLayoutItem[];
}

function estimateGridHeight(
  items: readonly DashboardLayoutItem[],
  rowHeight: number,
  margin: number,
): number {
  if (items.length === 0) return 120;
  const rows = items.reduce((max, it) => Math.max(max, it.y + it.h), 0);
  return rows * rowHeight + Math.max(0, rows - 1) * margin + margin;
}

function toRgl(items: DashboardLayoutItem[], cols: number): Layout {
  return items.map((it) => {
    const def = getCardDef(it.type);
    const { minW, minH, maxW, maxH } = layoutFloors(def, cols);
    return {
      i: it.id,
      x: it.x,
      y: it.y,
      w: it.w,
      h: it.h,
      minW,
      minH,
      maxW,
      maxH,
    };
  });
}

export function DashboardGrid({
  layout,
  editing,
  stats,
  supervision,
  supervisees,
  cardsEntered,
  statsLoading,
  contentReady,
  onEnterComplete,
  onLayoutChange,
  onRemove,
  onSuperviseeConfig,
}: {
  layout: DashboardLayout;
  editing: boolean;
  stats: DashboardStats;
  supervision: SupervisionStats | null;
  supervisees: Member[];
  /** Layout + enter animation finished. */
  cardsEntered: boolean;
  statsLoading: boolean;
  /** Stats visible with progress animation. */
  contentReady: boolean;
  onEnterComplete?: () => void;
  onLayoutChange: (bp: "lg" | "sm", items: DashboardLayoutItem[]) => void;
  onRemove: (id: string) => void;
  onSuperviseeConfig: (cardId: string, memberId: string) => void;
}) {
  const [breakpoint, setBreakpoint] = useState<"lg" | "sm">(getRglBreakpoint);
  const breakpointRef = useRef(breakpoint);
  breakpointRef.current = breakpoint;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const bpTransitionRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [layoutSettled, setLayoutSettled] = useState(false);
  const layoutSettledRef = useRef(false);
  const [entering, setEntering] = useState(false);
  const enterFiredRef = useRef(false);
  const [gridWidth, setGridWidth] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  // A hidden grid is display:none and measures 0: its observers wait until it is shown.
  const screenActive = useScreenActive();

  const cols = breakpoint === "sm" ? COLS.sm : COLS.lg;
  const rowHeight = breakpoint === "sm" ? ROW_HEIGHT.sm : ROW_HEIGHT.lg;
  const gridMargin = breakpoint === "sm" ? GRID_MARGIN.sm : GRID_MARGIN.lg;

  useEffect(() => {
    return () => {
      if (bpTransitionRef.current) clearTimeout(bpTransitionRef.current);
    };
  }, []);

  useEffect(() => {
    if (editing) {
      layoutSettledRef.current = true;
      setLayoutSettled(true);
      setEntering(false);
      enterFiredRef.current = true;
      onEnterComplete?.();
      return;
    }
    if (!layoutSettled || enterFiredRef.current) return;
    setEntering(true);
    const t = window.setTimeout(() => {
      enterFiredRef.current = true;
      setEntering(false);
      onEnterComplete?.();
    }, CARD_ENTER_MS);
    return () => window.clearTimeout(t);
  }, [layoutSettled, editing, onEnterComplete]);

  const markLayoutSettled = useCallback(() => {
    if (layoutSettledRef.current) return;
    layoutSettledRef.current = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setLayoutSettled(true));
    });
  }, []);

  const measureGridWidth = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const w = Math.round(el.getBoundingClientRect().width);
    if (w > 0) setGridWidth(w);
  }, []);

  useLayoutEffect(() => {
    measureGridWidth();
    // Sidebar / shell width animates on desktop — remeasure after transition.
    const t = window.setTimeout(measureGridWidth, LAYOUT_TRANSITION_MS + 40);
    return () => window.clearTimeout(t);
  }, [measureGridWidth, layout.lg.length]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !screenActive) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        const w = Math.round(entry.contentRect.width);
        if (w > 0) setGridWidth(w);
      } else {
        measureGridWidth();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureGridWidth, screenActive]);

  const gridGuideStyle = useMemo((): CSSProperties | undefined => {
    if (!editing || gridWidth <= 0) return undefined;
    const colWidth = (gridWidth - gridMargin * (cols - 1)) / cols;
    return {
      "--dash-step-x": `${colWidth + gridMargin}px`,
      "--dash-step-y": `${rowHeight + gridMargin}px`,
    } as CSSProperties;
  }, [cols, editing, gridWidth, gridMargin, rowHeight]);

  // List cards take the rows their content needs while viewed (DA-128).
  const [measuredRows, setMeasuredRows] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || editing || gridWidth <= 0 || !screenActive) return;
    const measure = () => {
      const next = new Map<string, number>();
      wrap.querySelectorAll<HTMLElement>("[data-fit-id]").forEach((fit) => {
        const content = fit.parentElement;
        const card = fit.closest<HTMLElement>(".dashboard-card");
        if (!content || !card) return;
        const px = card.offsetHeight - content.clientHeight + fit.offsetHeight;
        next.set(fit.dataset.fitId!, readyCore().rowsForHeight(px, rowHeight, gridMargin));
      });
      setMeasuredRows((prev) =>
        prev.size === next.size && [...next].every(([id, rows]) => prev.get(id) === rows) ? prev : next,
      );
    };
    let rafId = 0;
    const scheduleMeasure = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };
    measure();
    const ro = new ResizeObserver(scheduleMeasure);
    wrap.querySelectorAll("[data-fit-id]").forEach((fit) => ro.observe(fit));
    return () => {
      ro.disconnect();
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    };
  }, [editing, gridWidth, layout, breakpoint, rowHeight, gridMargin, screenActive]);

  const rglLayouts = useMemo<ResponsiveLayouts>(() => {
    const view = (items: DashboardLayoutItem[], cols: number) => {
      const fitted = fitLayoutToContent(items, measuredRows);
      if (!editing) return toRgl(fitted, cols).map((r) => ({ ...r, minH: Math.min(r.minH ?? r.h, r.h) }));
      // Edit mode shows the dashboard as viewed: rows close up, and a list card's
      // height follows its content, so only its width can be dragged.
      const locked = new Set(fitted.filter((it, i) => it !== items[i]).map((it) => it.id));
      return toRgl(compactLayoutVertical(fitted, cols), cols).map((r) =>
        locked.has(r.i) ? { ...r, minH: r.h, maxH: r.h } : r,
      );
    };
    return { lg: view(layout.lg, COLS.lg), sm: view(layout.sm, COLS.sm) };
  }, [layout, measuredRows, editing]);

  const smById = useMemo(() => new Map(layout.sm.map((it) => [it.id, it])), [layout.sm]);
  const itemsByBp = { lg: layout.lg, sm: layout.sm };

  /** A size picked in a card's ⋯: its wide-screen width, kept inside the card's limits. */
  function setSize(id: string, w: number) {
    const lg = layoutRef.current.lg;
    const next = lg.map((it) => {
      if (it.id !== id) return it;
      const { minW, maxW } = layoutFloors(getCardDef(it.type), COLS.lg);
      const width = snapWidth(w, minW, maxW);
      return normalizeLayoutItem({ ...it, w: width, x: Math.min(it.x, COLS.lg - width) }, COLS.lg);
    });
    onLayoutChange("lg", compactLayoutVertical(next, COLS.lg));
  }
  const isMobile = breakpoint === "sm";
  const layoutItems = isMobile ? layout.sm : layout.lg;
  const reservedHeight = useMemo(
    () => estimateGridHeight(layoutItems, rowHeight, gridMargin),
    [layoutItems, rowHeight, gridMargin],
  );
  const wrapStyle = useMemo((): CSSProperties => {
    const base: CSSProperties =
      gridWidth > 0 ? (gridGuideStyle ?? {}) : { minHeight: reservedHeight };
    return gridGuideStyle ? { ...base, ...gridGuideStyle } : base;
  }, [gridGuideStyle, gridWidth, reservedHeight]);

  const gridReady = gridWidth > 0;
  const measuring = gridReady && !layoutSettled;
  const showEnter = entering && !editing && layoutSettled;
  const shellVisible = layoutSettled || editing;
  const showSkeleton = shellVisible && cardsEntered && statsLoading && !editing;

  // Layout positions come from saved data — settle once width is known (don't
  // wait for RGL onLayoutChange, which may not fire if the grid never mounts).
  useEffect(() => {
    if (editing || !gridReady || layoutSettledRef.current) return;
    markLayoutSettled();
    const fallback = window.setTimeout(markLayoutSettled, 150);
    return () => window.clearTimeout(fallback);
  }, [editing, gridReady, markLayoutSettled]);

  return (
    <div
      ref={wrapRef}
      className={`dashboard-grid-wrap${layoutSettled ? " dashboard-grid-wrap--ready" : ""}${showEnter ? " dashboard-grid-wrap--enter" : ""}${showSkeleton ? " dashboard-grid-wrap--loading" : ""} ${editing ? "dashboard-grid-wrap--editing" : ""}`}
      style={wrapStyle}
    >
      {showSkeleton && <ScreenLoader status="" showTips={false} compact />}
      {gridReady && (
      <Responsive
        width={gridWidth}
        className={`dashboard-grid${measuring ? " dashboard-grid--measuring" : ""}${showEnter ? " dashboard-grid--enter" : ""}`}
        layouts={rglLayouts}
        breakpoints={BREAKPOINTS}
        cols={COLS}
        rowHeight={rowHeight}
        margin={[gridMargin, gridMargin] as const}
        containerPadding={[0, 0] as const}
        useCSSTransforms
        compactType={layoutSettled && !entering && (isMobile || !editing) ? "vertical" : null}
        preventCollision={editing && !isMobile}
        isDraggable={editing}
        isResizable={editing}
        onBreakpointChange={(bp) => {
          const next = bp === "sm" ? "sm" : "lg";
          setBreakpoint(next);
          if (bpTransitionRef.current) clearTimeout(bpTransitionRef.current);
          bpTransitionRef.current = setTimeout(() => {
            bpTransitionRef.current = null;
            const current = layoutRef.current;
            if (next === "lg" && readyCore().dashboardLgNeedsRepair(current.lg, cardLimits())) {
              onLayoutChange(
                "lg",
                compactLayoutVertical(
                  current.lg.map((it) => normalizeLayoutItem(it, 12)),
                  12,
                ),
              );
            } else if (next === "sm" && readyCore().dashboardSmNeedsRepack(current.sm, cardLimits())) {
              onLayoutChange("sm", normalizeSmLayout(current.sm));
            }
          }, LAYOUT_TRANSITION_MS);
        }}
        onLayoutChange={(_current: Layout, allLayouts: ResponsiveLayouts) => {
          if (!layoutSettledRef.current) {
            markLayoutSettled();
            return;
          }
          if (bpTransitionRef.current) return;
          // Only a drag or resize moves a card; in view the grid's report lags our layout by a render.
          if (!editing) return;
          const bp = breakpointRef.current;
          const bpCols = bp === "sm" ? COLS.sm : COLS.lg;
          const rgl = allLayouts[bp];
          if (!rgl) return;

          if (bp === "sm") {
            const merged = readyCore().dashboardMergeRglPositions(itemsByBp.sm, rgl, cardLimits(), bpCols) as DashboardLayoutItem[];
            const packed = normalizeSmLayout(merged);
            const prevSig = readyCore().dashboardLayoutSignature(layout.sm);
            const nextSig = readyCore().dashboardLayoutSignature(packed);
            if (prevSig !== nextSig) {
              onLayoutChange("sm", packed);
            }
            return;
          }

          // A resized card snaps to the nearest of S, M, L and W.
          const before = new Map(itemsByBp.lg.map((it) => [it.id, it.w]));
          const snapped = rgl.map((it) =>
            before.get(it.i) === it.w ? it : { ...it, w: snapWidth(it.w, it.minW ?? 1, it.maxW ?? bpCols) },
          );
          const merged = readyCore().dashboardMergeRglPositions(itemsByBp.lg, snapped, cardLimits(), bpCols) as DashboardLayoutItem[];
          onLayoutChange("lg", compactLayoutVertical(merged, 12));
        }}
      >
        {layout.lg.map((lgItem, cardIndex) => {
          const def = getCardDef(lgItem.type);
          const head = cardHead(lgItem.type);
          const item: DashboardLayoutItem =
            breakpoint === "sm" ? (smById.get(lgItem.id) ?? lgItem) : lgItem;
          const body = (
            <DashboardCardBody
              type={item.type}
              stats={stats}
              supervision={supervision}
              item={item}
              supervisees={supervisees}
              shellVisible={shellVisible}
              showSkeleton={showSkeleton}
              contentReady={contentReady}
              onSuperviseeConfig={(memberId) => onSuperviseeConfig(item.id, memberId)}
            />
          );
          return (
            <div
              key={item.id}
              className={`dashboard-card card${editing ? " dashboard-card--editing" : ""}${isStatCard(item.type) ? " dashboard-card--stat" : ""}`}
              data-state={head.state}
              style={
                {
                  "--card-i": cardIndex,
                  "--card-y": item.y,
                } as CSSProperties
              }
            >
              {editing && (
                <div className="dashboard-card-chrome">
                  <span className="dashboard-drag-handle" title="Drag to move" aria-hidden>
                    <GripIcon />
                  </span>
                  <span className="dashboard-card-menu" onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
                    <CardMenu
                      label={`${def.label} options`}
                      items={[
                        ...CARD_SIZES.map((s) => ({
                          id: `size-${s.name}`,
                          label: `${s.label} (${s.name})`,
                          kind: "check" as const,
                          checked: lgItem.w === s.w,
                          onSelect: () => setSize(lgItem.id, s.w),
                        })),
                        { id: "sep", label: "", kind: "separator" as const },
                        { id: "remove", label: "Remove card", danger: true, onSelect: () => onRemove(item.id) },
                      ]}
                    />
                  </span>
                </div>
              )}
              <div className="dashboard-card-head">
                <h3 className="dashboard-card-heading">{def.label}</h3>
                {head.link && (
                  <Link href={head.link.href} className="home-row-action">
                    {head.link.label}
                  </Link>
                )}
              </div>
              <div
                className={`dashboard-card-content${
                  contentReady ? " dashboard-card-content--ready" : ""
                }${showSkeleton ? " dashboard-card-content--loading" : ""}${
                  shellVisible && !contentReady && !showSkeleton
                    ? " dashboard-card-content--shell"
                    : ""
                }`}
              >
                {def.fitContent ? (
                  <div className="dashboard-card-fit" data-fit-id={item.id}>
                    {body}
                  </div>
                ) : (
                  body
                )}
              </div>
            </div>
          );
        })}
      </Responsive>
      )}
    </div>
  );
}
