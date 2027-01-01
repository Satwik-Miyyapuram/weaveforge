"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVisibleInterval } from "@/lib/hooks/use-visible-interval";
import { useRouter, useSearchParams } from "next/navigation";
import { useWhileShown } from "@/app/keep-alive";
import { useScreenActive } from "@/lib/hooks/use-screen-active";
import {
  EXPERIMENT_STATUSES,
  type Experiment,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ScreenLoading } from "@/components/screen-loading";
import { CardsViewIcon, CompareViewIcon } from "@/components/view-icons";
import { Select } from "@/components/select";
import { ClearFiltersButton, EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { CardColumns } from "@/components/card-columns";
import { ShareButton, usePinnedOwnerNames } from "@/features/sharing";
import { usePersistedState } from "@/lib/hooks/parts";
import { useScreenData } from "@/lib/hooks/use-screen-data";
import { emptyArray, emptyMap } from "@/lib/parts";
import { usePinnedSharing } from "@/lib/hooks/use-pinned-sharing";
import type { ExperimentsScreenData } from "@/features/experiments/application/parts";
import { desktop } from "@/lib/desktop/desktop-bridge";
import { ScreenHead } from "@/components/screen-head";
import { FilterRow } from "@/components/filter-row";
import { warnOnce } from "@/lib/error-report/parts";
import { ViewSwitch } from "@/components/view-switch";
import { useScreenSearch } from "@/lib/hooks/use-screen-search";
import { isOfflineBuild } from "@/deployment/build-target";
import { statusLabel } from "@/components/status-select";
import { ExperimentDetailScreen } from "./experiment-detail-screen";
import { FormError } from "@/components/form-error";
import { AddExperimentForm } from "./add-experiment-form";
import { ExperimentCard, experimentKey } from "./experiment-card";
import { CompareView } from "./experiments-compare";
import { compareChips } from "./compare-runs";
import { EXPERIMENT_SORTS, sanitizeExperimentSort, sortExperiments } from "./experiment-sort";
import { Button } from "@/components/button";
import { AddButton, MoreMenu } from "@/components/header-actions";
import { showToast, useHiddenKeys } from "@/lib/toast/index";
import { readyCore } from "@/lib/rust-core";
import { experimentsToCsv, experimentsToLatex } from "../application/experiment-latex";

type ExperimentsViewData = ExperimentsScreenData & { ownerNames: Map<string, string> };

export function ExperimentsScreen() {
  const router = useRouter();
  // A hidden kept screen keeps the URL it was last shown with, so it never rewrites it.
  const searchParams = useWhileShown(useSearchParams());
  const onScreen = useScreenActive();
  const [error, setError] = useState<string | null>(null);

  const isSharedView = searchParams.get("shared") === "1";
  const focusFromUrl = searchParams.get("experiment");
  const appliedFocus = useRef<string | null>(null);

  const loadScreen = useCallback(async (): Promise<ExperimentsViewData> => {
    const data = await getContainer().experiments.loadScreenData();
    // Owner labels arrive separately — see usePinnedOwnerNames. Awaiting the
    // lab directory here delayed the whole screen by ~1.8s.
    return { ...data, ownerNames: emptyMap<string, string>() };
  }, []);

  const { data, loading, error: loadError, reload: load, setData } = useScreenData(
    "experiments",
    loadScreen,
  );

  usePinnedOwnerNames(data, setData);

  useEffect(() => {
    setError(loadError);
  }, [loadError]);

  const items = data?.experiments ?? emptyArray<Experiment>();
  const pinnedSharedBy = data?.pinnedSharedBy ?? emptyMap<string, string>();
  const ownerNames = data?.ownerNames ?? emptyMap<string, string>();

  const [statusFilter, setStatusFilter] = usePersistedState<string[]>("thesis.experiments.status", []);
  const [view, setView] = usePersistedState<string>("thesis.experiments.view", "list");
  const [sortRaw, setSort] = usePersistedState<string>("thesis.experiments.sort", "updated");
  const sort = sanitizeExperimentSort(sortRaw);
  // The runs ticked in Compare; until the reader ticks one, the first three shown.
  const [tickedRaw, setTicked] = useState<string[] | null>(null);
  const [search, setSearch] = useState("");
  const [composeOpen, setComposeOpen] = useState(false);
  const [shareAllOpen, setShareAllOpen] = useState(false);

  const replace = useCallback(
    (e: Experiment) => {
      setData((prev) =>
        prev
          ? { ...prev, experiments: prev.experiments.map((x) => (x.id === e.id ? e : x)) }
          : prev,
      );
    },
    [setData],
  );

  useEffect(() => {
    // A build with a page per experiment sends the reader there. A static one
    // has no such page, and shows the experiment here instead.
    if (isOfflineBuild()) return;
    if (!onScreen) return;
    if (!focusFromUrl) {
      appliedFocus.current = null;
      return;
    }
    if (appliedFocus.current === focusFromUrl) return;
    appliedFocus.current = focusFromUrl;
    router.replace(readyCore().experimentHref(focusFromUrl, false));
  }, [focusFromUrl, router, onScreen]);

  const { isReadOnly: isReadOnlyExperiment, sharedOwnerName, isPinned: isPinnedExperiment } = usePinnedSharing({ isSharedView, pinnedSharedBy, ownerNames });

  // Poll while a run is actually in progress so metrics/status stay fresh.
  // Ungated it polled forever on a screen full of finished experiments, and
  // every tick asked the loader to re-fetch a cached payload — see the wording
  // on the live badge, which has to match what this actually does.
  const hasLiveRunning = useMemo(
    () => items.some((e) => e.status === "running" && !readyCore().isStaleRunningExperiment(e)),
    [items],
  );
  // Hidden window or a kept screen out of view: no polling (0.9.6 L4, M-kept screens).
  useVisibleInterval(hasLiveRunning && onScreen, () => void load(), 5000);

  // Stale-run cleanup, once per mount and deliberately *not* part of the load.
  //
  // It writes, and the load path runs on mount, on project switch and on every
  // poll above — hanging maintenance there made a read a mutation and had it
  // run several times over. The facade single-flights the call, so a second
  // mount (React's development double-invoke, or another tab) joins this one
  // rather than issuing the same updates again. Reload afterwards, so a run
  // that has just been marked abandoned is drawn as abandoned.
  useEffect(() => {
    let active = true;
    void getContainer()
      .experiments.reconcileStaleRuns()
      .then(() => {
        if (active) void load();
      })
      .catch((err: unknown) => warnOnce("experiments", "reconcile stale runs failed", err));
    return () => {
      active = false;
    };
  }, [load]);

  // Offline, the detail page below shares this route, and its edits (status,
  // result) are not in the list's data. Reload when the reader comes back.
  const prevFocus = useRef(focusFromUrl);
  useEffect(() => {
    if (prevFocus.current && !focusFromUrl) void load();
    prevFocus.current = focusFromUrl;
  }, [focusFromUrl, load]);

  const match = useScreenSearch(search, "experiment");
  // Runs deleted but still undoable leave the list itself (D-07), so the
  // columns are dealt once, not again when the reload drops them.
  const hiddenKeys = useHiddenKeys();
  const visible = useMemo(() => {
    const set = new Set(statusFilter);
    const shown = items.filter((e) => !hiddenKeys.has(experimentKey(e.id)));
    const byStatus = set.size === 0 ? shown : shown.filter((e) => set.has(e.status));
    const found = match(byStatus, (e) => e.id, (e) => [e.name, e.hypothesis, e.branch, e.resultNote].join(" "));
    return sortExperiments(found, sort);
  }, [items, statusFilter, match, hiddenKeys, sort]);

  const ticked = useMemo(() => tickedRaw ?? visible.slice(0, 3).map((e) => e.id), [tickedRaw, visible]);
  const toggleTicked = useCallback(
    (id: string) => setTicked(ticked.includes(id) ? ticked.filter((x) => x !== id) : [...ticked, id]),
    [ticked],
  );
  const eyebrow = useMemo(() => {
    const base = experimentsEyebrow(items);
    if (view !== "compare" || !base) return base;
    const runs = `${items.length} ${items.length === 1 ? "run" : "runs"}`;
    return [runs, ...compareChips(visible, ticked, readyCore().metricKeysOf(visible))].join(" · ");
  }, [items, view, visible, ticked]);

  // The static build has no page per experiment, so the list's own route stands
  // in for one: with `?experiment=` set it *is* the experiment's page, the way
  // `/papers/?paper=` is a paper's. It used to open over the list in a dialog,
  // which made an experiment the one thing in the app you could not link to,
  // go back from, or read at full width.
  if (isOfflineBuild() && focusFromUrl) return <ExperimentDetailScreen id={focusFromUrl} />;

  if (loading) {
    return <ScreenLoading status="Loading experiments…" />;
  }

  return (
    <section className="screen screen--wide">
      <ScreenHead
        eyebrow={eyebrow}
        search={items.length > 0 ? { value: search, onChange: setSearch, label: "Search runs" } : undefined}
      >
        <AddButton label="New experiment" onClick={() => setComposeOpen(true)} />
        {/* The SDK token and Share all are occasional: one click away rather
            than a chooser in front of New experiment (DA-71). */}
        {(desktop() || items.length > 0) && (
          <MoreMenu
            items={[
              ...(desktop()
                ? [{
                    id: "sdk",
                    label: "Python SDK token",
                    icon: <NavIcon name="sync" />,
                    title: "Make a token so training scripts log runs here",
                    // One page holds every token (DA-132); its form starts on Experiments.
                    onSelect: () => router.push("/settings#settings-tokens"),
                  }]
                : []),
              ...(visible.length > 0
                ? [
                    {
                      id: "copy-latex",
                      label: "Copy LaTeX table",
                      title: "Copy visible or ticked runs as a publication-ready booktabs LaTeX table with bold best metrics",
                      onSelect: () => {
                        const target =
                          view === "compare" && ticked.length > 0
                            ? visible.filter((e) => ticked.includes(e.id))
                            : visible;
                        const tex = experimentsToLatex(target, {
                          isLowerBetter: (k) => readyCore().metricLowerIsBetter(k),
                          caption: "Experiment comparison",
                        });
                        void navigator.clipboard
                          .writeText(tex)
                          .then(() => showToast(`Copied LaTeX table (${target.length} run${target.length === 1 ? "" : "s"})`))
                          .catch(() => showToast("Clipboard unavailable"));
                      },
                    },
                    {
                      id: "download-csv",
                      label: "Download CSV",
                      title: "Download visible or ticked experiment runs as CSV",
                      onSelect: () => {
                        const target =
                          view === "compare" && ticked.length > 0
                            ? visible.filter((e) => ticked.includes(e.id))
                            : visible;
                        const csv = experimentsToCsv(target);
                        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = "experiments.csv";
                        a.click();
                        URL.revokeObjectURL(url);
                        showToast(`Downloaded experiments.csv (${target.length} run${target.length === 1 ? "" : "s"})`);
                      },
                    },
                  ]
                : []),
              ...(items.length > 0
                ? [{
                    id: "share-all",
                    label: "Share all",
                    icon: <NavIcon name="share" />,
                    title: "Share every experiment in this project",
                    onSelect: () => setShareAllOpen(true),
                  }]
                : []),
              ]}
          />
        )}
      </ScreenHead>

      {composeOpen && (
        <Modal title="New experiment" onClose={() => setComposeOpen(false)}>
          <AddExperimentForm
            onCancel={() => setComposeOpen(false)}
            onAdded={(id) => {
              setComposeOpen(false);
              void load();
              showToast("Experiment created", { label: "Open", run: () => router.push(readyCore().experimentHref(id, isOfflineBuild())) });
            }}
          />
        </Modal>
      )}

      {items.length > 0 && (
        <ShareButton
          resourceType="experiment"
          resourceId={null}
          title="Share all your experiments"
          label="Share all"
          hideTrigger
          open={shareAllOpen}
          onOpenChange={setShareAllOpen}
        />
      )}

      {items.length > 0 && (
        <FilterRow
          label="Filter experiments"
          search={{ value: search, onChange: setSearch, label: "Search runs" }}
          resultsLabel={`Show ${visible.length} ${visible.length === 1 ? "run" : "runs"}`}
          lead={
            <Select className="filter-select" aria-label="Sort runs" value={sort} onChange={(e) => setSort(e.target.value)}>
              {EXPERIMENT_SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          }
          facets={[
            {
              id: "fprogress",
              label: "Status",
              chipPrefix: "Status: ",
              values: statusFilter,
              onChange: setStatusFilter,
              options: EXPERIMENT_STATUSES.map((s) => ({ value: s, label: statusLabel(s) })),
            },
          ]}
        >
          <ViewSwitch
            label="Experiments view"
            iconOnly
            value={view}
            onChange={setView}
            options={[
              { value: "list", label: "Cards", icon: <CardsViewIcon /> },
              { value: "compare", label: "Compare", icon: <CompareViewIcon /> },
            ]}
          />
        </FilterRow>
      )}

      {error && <FormError>{error}</FormError>}
      {!error && items.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="flask" />}
          title="No experiments yet"
          body="An experiment is one run you can point at: what you changed, what came out, and which paper it came from. Record the first one and the chain starts here."
          action={
            <Button
              variant="primary"
              onClick={() => setComposeOpen(true)}
            >
              New experiment
            </Button>
          }
        />
      )}
      {items.length > 0 && visible.length === 0 && (
        <EmptyState
          variant="no-results"
          body="No experiments match."
          action={<ClearFiltersButton onClear={() => { setStatusFilter([]); setSearch(""); }} />}
        />
      )}

      {visible.length > 0 &&
        (view === "compare" ? (
          <CompareView experiments={visible} selected={ticked} onToggle={toggleTicked} />
        ) : (
          // Masonry like Papers and Notes, wider: a run card carries charts and chips.
          <CardColumns
            className="exp-columns"
            items={visible}
            getKey={(e) => e.id}
            minColumnWidth={380}
            gap={16}
            deferOffscreen={visible.length > 20}
            renderItem={(e) => (
              <ExperimentCard
                exp={e}
                readOnly={isReadOnlyExperiment(e.id)}
                isPinned={isPinnedExperiment(e.id)}
                sharedByName={sharedOwnerName(e.id)}
                onReplace={replace}
                onChanged={load}
              />
            )}
          />
        ))}

    </section>
  );
}

/** "5 runs · 2 running": the header count (design rules §3). */
function experimentsEyebrow(experiments: Experiment[]): string | undefined {
  if (experiments.length === 0) return undefined;
  const running = experiments.filter((e) => e.status === "running").length;
  const total = `${experiments.length} ${experiments.length === 1 ? "run" : "runs"}`;
  return running > 0 ? `${total} · ${running} running` : total;
}

