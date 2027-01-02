"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useWhileShown } from "@/app/keep-alive";
import {
  localIsoDate,
  type Experiment,
  type Milestone,
  type Paper,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ScreenLoading } from "@/components/screen-loading";
import { ClearFiltersButton, EmptyState } from "@/components/empty-state";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { NavIcon } from "@/app/nav-icon";
import { ShareButton, usePinnedOwnerNames } from "@/features/sharing";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { emptyArray, emptyMap } from "@/lib/parts";
import { usePinnedSharing } from "@/lib/hooks/use-pinned-sharing";
import type { PlanScreenData } from "@/features/plan/application/parts";
import { ScreenHead } from "@/components/screen-head";
import { FormError } from "@/components/form-error";
import { readyCore } from "@/lib/rust-core";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import { useHiddenKeys } from "@/lib/toast/index";
import { MilestoneForm } from "./milestone-form";
import { MilestoneCard, milestoneKey } from "./milestone-card";
import { loadLinkedMilestone } from "./plan-deep-link";
import { nextMilestone } from "./plan-next";
import { Button } from "@/components/button";
import { AddButton } from "@/components/header-actions";

type PlanViewData = PlanScreenData & { ownerNames: Map<string, string> };

/**
 * Plan screen: forward-looking milestones with structured dependencies
 * (other milestones / experiments / papers / external needs) and compute
 * requirements. Milestone events post to Mattermost when configured.
 */
export function PlanScreen() {
  // A hidden kept screen keeps the URL it was last shown with.
  const searchParams = useWhileShown(useSearchParams());
  const [error, setError] = useState<string | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [search, setSearch] = useState("");

  const isSharedView = searchParams.get("shared") === "1";
  const focusFromUrl = searchParams.get("milestone");
  const appliedFocus = useRef<string | null>(null);

  const loadScreen = useCallback(async (): Promise<PlanViewData> => {
    const data = await getContainer().plan.loadScreenData();
    // Owner labels arrive separately — see usePinnedOwnerNames. Awaiting the
    // lab directory here delayed the whole screen by ~1.8s.
    return { ...data, ownerNames: emptyMap<string, string>() };
  }, []);

  const { data, loading, error: loadError, reload: load, setData } = useScreenData("plan", loadScreen);

  usePinnedOwnerNames(data, setData);

  useEffect(() => {
    setError(loadError);
  }, [loadError]);

  const allItems = data?.milestones ?? emptyArray<Milestone>();
  const hiddenKeys = useHiddenKeys();
  const items = useMemo(
    () => allItems.filter((m) => !hiddenKeys.has(milestoneKey(m.id))),
    [allItems, hiddenKeys],
  );
  const papers = data?.papers ?? emptyArray<Paper>();
  const experiments = data?.experiments ?? emptyArray<Experiment>();
  const pinnedSharedBy = data?.pinnedSharedBy ?? emptyMap<string, string>();
  const milestoneCanComment = data?.milestoneCanComment ?? emptyMap<string, boolean>();
  const ownerNames = data?.ownerNames ?? emptyMap<string, string>();

  useEffect(() => {
    if (!focusFromUrl) {
      appliedFocus.current = null;
      return;
    }
    if (appliedFocus.current === focusFromUrl) return;
    const focused = items.find((m) => m.id === focusFromUrl);
    if (focused) {
      appliedFocus.current = focusFromUrl;
      requestAnimationFrame(() => {
        document.getElementById(`milestone-${focusFromUrl}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
      return;
    }
    if (isSharedView || pinnedSharedBy.has(focusFromUrl)) {
      // The cleanup drops a fetch that lands after the link or screen changed.
      return loadLinkedMilestone(
        () => getContainer().plan.getMilestone(focusFromUrl),
        (m) => {
          appliedFocus.current = focusFromUrl;
          setData((prev) =>
            prev && !prev.milestones.some((x) => x.id === m.id)
              ? { ...prev, milestones: [...prev.milestones, m] }
              : prev,
          );
          requestAnimationFrame(() => {
            document.getElementById(`milestone-${focusFromUrl}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
          });
        },
        (err) => {
          logToApp({ level: "warn", source: "plan", message: "Could not load the linked milestone", detail: formatError(err) });
        },
      );
    }
  }, [focusFromUrl, items, isSharedView, pinnedSharedBy, setData]);

  const { isReadOnly: isReadOnlyMilestone, sharedOwnerName, isPinned: isPinnedMilestone } = usePinnedSharing({ isSharedView, pinnedSharedBy, ownerNames });

  const replace = useCallback(
    (m: Milestone) => {
      setData((prev) =>
        prev
          ? { ...prev, milestones: prev.milestones.map((x) => (x.id === m.id ? m : x)) }
          : prev,
      );
    },
    [setData],
  );

  // Resolve dependency refIds to display labels.
  const labels = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of papers) map.set(p.id, p.title);
    for (const e of experiments) map.set(e.id, e.name);
    for (const m of items) map.set(m.id, m.title);
    return map;
  }, [papers, experiments, items]);

  const ownItems = useMemo(
    () => items.filter((m) => !pinnedSharedBy.has(m.id)),
    [items, pinnedSharedBy],
  );

  // Every milestone in due order on one rail; the first open one is next.
  const match = useScreenSearch(search, "milestone");
  const ordered = useMemo(
    () => match(readyCore().sortByDue(items), (m) => m.id, (m) => `${m.title} ${m.description ?? ""}`),
    [items, match],
  );
  const next = nextMilestone(ordered);
  const doneCount = items.filter((m) => m.status === "done").length;
  const remainingCount = items.length - doneCount;
  const [showCompleted, setShowCompleted] = useState(false);
  const autoScrolled = useRef(false);

  // Preserve the chained rail: optionally fold leading completed milestones when
  // >3 exist (unless searching or deep-linked) so the active milestone is first in view.
  const leadingDoneCount = useMemo(() => {
    if (search.trim() || focusFromUrl || !next) return 0;
    const idx = ordered.findIndex((m) => m.id === next.id);
    if (idx <= 3) return 0;
    return ordered.slice(0, idx).every((m) => m.status === "done") ? idx : 0;
  }, [ordered, next, search, focusFromUrl]);
  const railItems = leadingDoneCount > 0 && !showCompleted ? ordered.slice(leadingDoneCount) : ordered;

  // Preserve the chained rail and scroll straight to the active `next` milestone
  // on initial load when finished milestones sit above it (no URL focus).
  useEffect(() => {
    if (autoScrolled.current || focusFromUrl || !next || doneCount === 0) return;
    autoScrolled.current = true;
    const raf = requestAnimationFrame(() => {
      document.getElementById(`milestone-${next.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusFromUrl, next, doneCount]);

  const jumpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpFrameRef = useRef(0);
  const jumpedElRef = useRef<HTMLElement | null>(null);
  useEffect(() => () => {
    if (jumpFrameRef.current) {
      cancelAnimationFrame(jumpFrameRef.current);
      jumpFrameRef.current = 0;
    }
    if (jumpTimerRef.current !== null) {
      clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    jumpedElRef.current?.classList.remove("is-jumped");
    jumpedElRef.current = null;
  }, []);

  const jumpTo = useCallback(
    (id: string) => {
      if (jumpFrameRef.current) cancelAnimationFrame(jumpFrameRef.current);
      jumpFrameRef.current = requestAnimationFrame(() => {
        jumpFrameRef.current = 0;
        const el = document.getElementById(`milestone-${id}`);
        if (!el) return;
        if (jumpTimerRef.current !== null) {
          clearTimeout(jumpTimerRef.current);
          jumpTimerRef.current = null;
        }
        if (jumpedElRef.current && jumpedElRef.current !== el) {
          jumpedElRef.current.classList.remove("is-jumped");
        }
        jumpedElRef.current = el;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("is-jumped");
        jumpTimerRef.current = setTimeout(() => {
          jumpTimerRef.current = null;
          el.classList.remove("is-jumped");
          if (jumpedElRef.current === el) jumpedElRef.current = null;
        }, 1400);
      });
    },
    [],
  );

  if (loading) {
    return <ScreenLoading status="Loading plan…" />;
  }

  function renderStep(m: Milestone) {
    const state = m.status === "done" ? "done" : m === next ? "next" : "future";
    return (
      <li key={m.id} className="plan-step" data-state={state}>
        <span className="plan-step-dot" aria-hidden />
        <MilestoneCard
          milestone={m}
          next={m === next}
          labels={labels}
          papers={papers}
          experiments={experiments}
          milestones={items}
          readOnly={isReadOnlyMilestone(m.id)}
          isPinned={isPinnedMilestone(m.id)}
          sharedByName={sharedOwnerName(m.id)}
          canComment={milestoneCanComment.get(m.id) ?? false}
          onReplace={replace}
          onChanged={load}
          onError={setError}
          onJump={jumpTo}
        />
      </li>
    );
  }

  const todayIso = localIsoDate(new Date());
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const nextUpcoming = items
    .filter((m) => m.status !== "done" && m.targetDate)
    .map((m) => {
      const targetIso = m.targetDate!.slice(0, 10);
      return {
        title: m.title,
        days: Math.ceil((Date.parse(`${targetIso}T00:00:00Z`) - todayMs) / 86_400_000),
      };
    })
    .filter((x) => Number.isFinite(x.days))
    .sort((a, b) => a.days - b.days)[0];
  const nextDeadlineLabel = !nextUpcoming
    ? null
    : nextUpcoming.days < 0
      ? `${Math.abs(nextUpcoming.days)}d overdue (${nextUpcoming.title})`
      : nextUpcoming.days === 0
        ? `due today (${nextUpcoming.title})`
        : `next deadline in ${nextUpcoming.days}d (${nextUpcoming.title})`;

  return (
    <section className="screen plan-screen">
      <ScreenHead
        eyebrow={[
          doneCount > 0 && remainingCount > 0
            ? `${remainingCount} remaining · ${doneCount} done`
            : `${items.length} milestone${items.length === 1 ? "" : "s"}`,
          nextDeadlineLabel,
        ]
          .filter(Boolean)
          .join(" · ")}
        search={items.length > 0 ? { value: search, onChange: setSearch, label: "Search milestones" } : undefined}
      >
        <AddButton label="New milestone" onClick={() => setComposeOpen(true)} />
        {ownItems.length > 0 && (
          <ShareButton
            resourceType="milestone"
            resourceId={null}
            title="Share your whole plan"
            label="Share plan"
          />
        )}
      </ScreenHead>

      {composeOpen && (
        <Modal title="New milestone" onClose={() => setComposeOpen(false)}>
          <MilestoneForm
            papers={papers}
            experiments={experiments}
            milestones={items}
            onSaved={() => {
              setComposeOpen(false);
              void load();
            }}
          />
        </Modal>
      )}

      {error && <FormError>{error}</FormError>}
      {!error && items.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="flag" />}
          title="No milestones yet"
          body="A milestone is a date you are steering by — a submission, a review, a chapter handed over. Sketch the road ahead and the plan screen starts counting towards it."
          action={
            <Button
              variant="primary"
              onClick={() => setComposeOpen(true)}
            >
              New milestone
            </Button>
          }
        />
      )}

      {items.length > 0 && ordered.length === 0 && (
        <EmptyState
          variant="no-results"
          body="No milestones match."
          action={<ClearFiltersButton onClear={() => setSearch("")} />}
        />
      )}
      {ordered.length > 0 && (
        <>
          {leadingDoneCount > 0 && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
              <span className="muted" style={{ fontSize: "var(--fs-sm)" }}>
                {showCompleted
                  ? `Showing ${leadingDoneCount} completed milestones on the chain`
                  : `${leadingDoneCount} completed milestones above`}
              </span>
              <Button variant="ghost" size="sm" onClick={() => setShowCompleted((v) => !v)}>
                {showCompleted ? "Fold completed" : "Show completed"}
              </Button>
            </div>
          )}
          <ol className="exp-list plan-list plan-rail">{railItems.map(renderStep)}</ol>
        </>
      )}
    </section>
  );
}


