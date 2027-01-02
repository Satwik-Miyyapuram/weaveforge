"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { getContainer } from "@/bootstrap";
import { useProfile, useSupervisees } from "@/features/org/profile";
import { useProject } from "@/features/projects";
import { Modal } from "@/components/modal";
import { formatError } from "@/lib/format-error";

import type { DashboardLayout, DashboardCardType } from "@weaveforge/core";
import {
  readDeviceSnapshot,
  registerDashboardUiCacheClear,
  writeDeviceSnapshot,
} from "@/lib/cache/parts";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { Button } from "@/components/button";

import {
  appendCardPair,
  cardLimits,
  clearLegacyLayoutStorage,
  initialDashboardLayout,
  keepHiddenCards,
  visibleLayout,
} from "../application/parts";
import { useModuleRegistry } from "@/lib/hooks/parts";
import { ContributedHomeCards } from "@/components/contributed-ui";
const DashboardGrid = dynamic(() => import("./dashboard-grid").then((m) => m.DashboardGrid), { ssr: false });
const AddPaperForm = dynamic(() => import("@/features/papers").then((m) => m.AddPaperForm), { ssr: false });
const AddLogEntryForm = dynamic(() => import("@/features/logbook").then((m) => m.AddLogEntryForm), { ssr: false });
import { DashboardEditBar } from "./dashboard-edit-bar";
import { ContinueCard } from "./continue-card";
import { GettingStartedCard } from "./getting-started-card";
import { HomeSubtitle } from "./home-subtitle";
import { CardPickerSheet } from "./card-picker-sheet";
import { useDashboardStats } from "./use-dashboard-stats";
import { FormError } from "@/components/form-error";
import { ScreenHead } from "@/components/screen-head";
import { showToast } from "@/lib/toast/index";
import { readyCore } from "@/lib/rust-core";
import { useScreenShown } from "@/lib/screen-shown";

// Kept beside the repository memo on purpose (xapi-11): this holds the
// *finalized* layout (supervisor defaults applied) and is read synchronously,
// so a remount paints at once. The repository memo is async and holds the raw
// layout; without this the loader would flash on every visit. It always
// revalidates through the repository, and sign-out clears it.
const layoutCache = new Map<string, DashboardLayout>();
registerDashboardUiCacheClear(() => layoutCache.clear());

/** The device copy of a project's last shown layout (desktop and phone only). */
function layoutSnapshotName(projectId: string): string {
  return `dashboard-layout:${projectId}`;
}

function readLayoutSnapshot(projectId: string): DashboardLayout | null {
  const saved = readDeviceSnapshot<DashboardLayout>(layoutSnapshotName(projectId));
  return saved && Array.isArray(saved.lg) ? saved : null;
}

export function DashboardScreen() {
  const router = useRouter();
  const { current: project, fromSnapshot: projectsFromSnapshot } = useProject();
  const projectId = project?.id;
  const { profile, loading: profileLoading } = useProfile();
  const supervisees = useSupervisees();
  const isSupervisor = supervisees.length > 0;

  const [layout, setLayout] = useState<DashboardLayout | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [quickModal, setQuickModal] = useState<"paper" | "log" | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutReady = useRef(false);
  const layoutDirty = useRef(false);
  // Set when the stored layout failed to load: the screen then shows the
  // default, and saving it would overwrite the user's real layout.
  const layoutLoadFailed = useRef(false);
  const pendingSave = useRef<(() => void) | null>(null);
  const [cardsEntered, setCardsEntered] = useState(false);
  // The project whose device copy is on screen while its live layout loads.
  const snapshotFor = useRef<string | null>(null);
  const [layoutFromSnapshot, setLayoutFromSnapshot] = useState(false);

  const { allModules } = useModuleRegistry();
  const onIds = useMemo(() => new Set(allModules.map((m) => m.id)), [allModules]);

  // Cards of a switched-off module stay saved but are not drawn.
  const syncLayouts = useMemo(
    () =>
      layout
        ? (readyCore().dashboardSyncLayouts(visibleLayout(layout, onIds), cardLimits()) as DashboardLayout)
        : null,
    [layout, onIds],
  );

  const cardTypes = useMemo(
    () => syncLayouts?.lg.map((c) => c.type) ?? [],
    [syncLayouts],
  );

  const { stats, supervision, statsLoading, statsError, fromSnapshot: statsFromSnapshot } = useDashboardStats(
    cardTypes,
    supervisees,
  );

  const handleEnterComplete = useCallback(() => setCardsEntered(true), []);
  const contentReady = !statsLoading && !layoutLoading;
  // Shown once the cards are laid out, from the device snapshot or live.
  useScreenShown("dashboard", !layoutLoading);
  // Edits wait until project, layout and stats are all live.
  const fromSnapshot = Boolean(projectsFromSnapshot) || layoutFromSnapshot || statsFromSnapshot;


  // Load saved layout from the database when project changes (after profile is ready).
  useEffect(() => {
    // An edit still waiting for the debounce belongs to the project being left:
    // save it now, before the flags below forget it (P2-140).
    pendingSave.current?.();
    pendingSave.current = null;
    setCardsEntered(false);
    if (!projectId) return;
    // Paints this project's device copy (once) while the live layout is not there yet.
    const showSnapshot = () => {
      if (snapshotFor.current === projectId) return true;
      const saved = readLayoutSnapshot(projectId);
      if (!saved) return false;
      snapshotFor.current = projectId;
      setLayout(saved);
      setLayoutLoading(false);
      setLayoutFromSnapshot(true);
      return true;
    };
    if (profileLoading) {
      showSnapshot();
      return;
    }
    let active = true;
    layoutReady.current = false;
    layoutDirty.current = false;
    setLayoutError(null);

    const supervisorLayout = supervisees.length > 0;
    const cacheKey = readyCore().dashboardLayoutCacheKey(projectId, supervisorLayout);

    const cached = layoutCache.get(cacheKey);
    if (cached) {
      const next = readyCore().dashboardFinalizeLayout(cached, cardLimits()) as DashboardLayout;
      layoutCache.set(cacheKey, next);
      setLayout(next);
      setLayoutLoading(false);
      layoutReady.current = true;
      snapshotFor.current = null;
      setLayoutFromSnapshot(false);
    } else if (!showSnapshot()) {
      setLayout(null);
      setLayoutLoading(true);
    }

    clearLegacyLayoutStorage(projectId);

    (async () => {
      try {
        layoutLoadFailed.current = false;
        const stored = await getContainer().dashboard.getLayout(projectId);
        if (!active) return;
        // A layout saved before the current default can carry holes beside its
        // cards; this closes them too.
        const next = initialDashboardLayout(stored, supervisorLayout);
        layoutCache.set(cacheKey, next);
        writeDeviceSnapshot(layoutSnapshotName(projectId), next);
        setLayout(next);
      } catch (err) {
        if (!active) return;
        layoutLoadFailed.current = true;
        setLayoutError(formatError(err));
        const next = initialDashboardLayout(null, supervisorLayout);
        layoutCache.set(cacheKey, next);
        setLayout(next);
      } finally {
        if (active) {
          setLayoutLoading(false);
          layoutReady.current = true;
          snapshotFor.current = null;
          setLayoutFromSnapshot(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [projectId, profileLoading, supervisees.length]);

  // Debounced save to the database (user edits only).
  useEffect(() => {
    if (!projectId || !layoutReady.current || layoutLoadFailed.current || layoutLoading || !layout || !layoutDirty.current) {
      return;
    }
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const save = () => {
      pendingSave.current = null;
      const supervisorLayout = supervisees.length > 0;
      const cacheKey = readyCore().dashboardLayoutCacheKey(projectId, supervisorLayout);
      const toSave = readyCore().dashboardFinalizeLayout(
        readyCore().dashboardSyncLayouts(layout, cardLimits()) as DashboardLayout,
        cardLimits(),
      ) as DashboardLayout;
      void getContainer()
        .dashboard.saveLayout(projectId, toSave)
        .then(() => {
          layoutCache.set(cacheKey, toSave);
          layoutDirty.current = false;
        })
        .catch((err) => setLayoutError(formatError(err)));
    };
    pendingSave.current = save;
    saveTimer.current = setTimeout(save, 600);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [layout, projectId, layoutLoading, supervisees.length]);

  // Leaving within the debounce window still saves the last edit.
  useEffect(() => () => pendingSave.current?.(), []);

  const markDirty = useCallback(() => {
    layoutDirty.current = true;
  }, []);

  const handleLayoutChange = useCallback(
    (bp: "lg" | "sm", items: DashboardLayout["lg"]) => {
      markDirty();
      setLayout((prev) => (prev ? { ...prev, [bp]: keepHiddenCards(prev[bp], items, onIds) } : prev));
    },
    [markDirty, onIds],
  );

  const handleRemove = useCallback(
    (id: string) => {
      markDirty();
      setLayout((prev) =>
        prev
          ? {
              lg: prev.lg.filter((c) => c.id !== id),
              sm: prev.sm.filter((c) => c.id !== id),
            }
          : prev,
      );
    },
    [markDirty],
  );

  const handleAdd = useCallback(
    (type: DashboardCardType) => {
      markDirty();
      setLayout((prev) => (prev ? appendCardPair(prev, type) : prev));
      setPickerOpen(false);
    },
    [markDirty],
  );

  const handleReset = useCallback(() => {
    const before = layout;
    markDirty();
    setLayout(initialDashboardLayout(null, isSupervisor));
    if (before) showToast("Layout reset", { label: "Undo", run: () => { markDirty(); setLayout(before); } });
  }, [isSupervisor, layout, markDirty]);

  const handleDone = useCallback(() => {
    setEditing(false);
    markDirty();
    setLayout((prev) =>
      prev ? (readyCore().dashboardFinalizeLayout(prev, cardLimits()) as DashboardLayout) : prev,
    );
  }, [markDirty]);

  const handleSuperviseeConfig = useCallback(
    (cardId: string, memberId: string) => {
      markDirty();
      setLayout((prev) =>
        prev
          ? {
              lg: prev.lg.map((c) =>
                c.id === cardId ? { ...c, config: { ...c.config, memberId } } : c,
              ),
              sm: prev.sm.map((c) =>
                c.id === cardId ? { ...c, config: { ...c.config, memberId } } : c,
              ),
            }
          : prev,
      );
    },
    [markDirty],
  );

  const handleQuickCreateVault = useCallback(
    async (kind: "note" | "canvas") => {
      try {
        const existing = await getContainer().vault.listPages();
        const taken = new Set(existing.map((p) => readyCore().normalizeTitleKey(p.title)));
        const title = readyCore().uniqueTitle(kind === "canvas" ? "Untitled canvas" : "Untitled", taken);
        const page = await getContainer().vault.manageVaultPage.add(
          kind === "canvas" ? { title, kind: "canvas" } : { title },
        );
        router.push(`/notes?page=${encodeURIComponent(page.id)}`);
      } catch (err) {
        setLayoutError(formatError(err));
      }
    },
    [router],
  );

  const activeCardTypes = useMemo(() => new Set<DashboardCardType>(cardTypes), [cardTypes]);

  const showGrid =
    syncLayouts !== null &&
    !layoutLoading &&
    (syncLayouts.lg.length > 0 || editing);

  return (
    <section className="screen dashboard-screen">
      <ScreenHead title={project?.name ?? "Home"} phoneTitle="Home">
        <DashboardEditBar
          editing={editing}
          onCustomize={() => setEditing(true)}
          onDone={handleDone}
          onReset={handleReset}
          onAdd={() => setPickerOpen(true)}
          onQuickNote={() => void handleQuickCreateVault("note")}
          onQuickCanvas={() => void handleQuickCreateVault("canvas")}
          onQuickPaper={() => setQuickModal("paper")}
          onQuickLog={() => setQuickModal("log")}
          disabled={fromSnapshot}
        />
      </ScreenHead>
      {!editing && <HomeSubtitle attention={stats.attention} />}
      {fromSnapshot && !editing && (
        <p className="muted dashboard-snapshot-note">Showing your last saved view. Updating…</p>
      )}
      {editing && (
        <p className="muted dashboard-edit-hint"><span className="dashboard-edit-hint-desk">Drag to move. Drag an edge to resize; it snaps to S, M, L or W.</span><span className="dashboard-edit-hint-phone">Drag the grip to move. Size in ⋮.</span></p>
      )}

      {layoutLoading && <ScreenLoader status="Loading dashboard…" compact />}
      {layoutError && <FormError>{layoutError}</FormError>}
      {statsError && (
        <p className="error dashboard-inline-error" role="alert">
          {statsError}
        </p>
      )}

      {!layoutLoading && syncLayouts && syncLayouts.lg.length === 0 && !editing && (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="home" />}
          title="No cards yet"
          body="Pick what this dashboard shows: papers to read, recent log entries, milestones and more."
          action={
            <Button variant="primary" onClick={() => setEditing(true)} disabled={fromSnapshot}>
              Customize
            </Button>
          }
        />
      )}

      {showGrid && project && !editing && !statsLoading && (
        <GettingStartedCard
          stats={stats}
          onQuickPaper={() => setQuickModal("paper")}
          onQuickNote={() => void handleQuickCreateVault("note")}
          onQuickLog={() => setQuickModal("log")}
        />
      )}

      {showGrid && project && <ContinueCard key={project.id} projectId={project.id} />}

      {showGrid && syncLayouts && project && (
        <DashboardGrid
          key={`${project.id}-${isSupervisor}`}
          layout={syncLayouts}
          editing={editing}
          stats={stats}
          supervision={supervision}
          supervisees={supervisees}
          cardsEntered={cardsEntered || editing}
          statsLoading={statsLoading}
          contentReady={contentReady || editing}
          onEnterComplete={handleEnterComplete}
          onLayoutChange={handleLayoutChange}
          onRemove={handleRemove}
          onSuperviseeConfig={handleSuperviseeConfig}
        />
      )}

      {showGrid && <ContributedHomeCards />}

      {pickerOpen && (
        <CardPickerSheet
          supervises={isSupervisor}
          onIds={onIds}
          activeTypes={activeCardTypes}
          onPick={handleAdd}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {quickModal === "paper" && (
        <Modal title="Add paper" onClose={() => setQuickModal(null)}>
          <AddPaperForm
            onCancel={() => setQuickModal(null)}
            onAdded={(paper, created) => {
              setQuickModal(null);
              showToast(created ? "Paper added" : "Already in library");
              router.push(`/papers?paper=${encodeURIComponent(paper.id)}`);
            }}
          />
        </Modal>
      )}

      {quickModal === "log" && (
        <Modal title="Log entry" onClose={() => setQuickModal(null)}>
          <AddLogEntryForm
            onCancel={() => setQuickModal(null)}
            onAdded={() => {
              setQuickModal(null);
              showToast("Log entry saved");
            }}
          />
        </Modal>
      )}
    </section>
  );
}
