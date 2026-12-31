"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { getContainer } from "@/bootstrap";
import { Modal } from "@/components/modal";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { useProject } from "./project-provider";
import { useSubmit, WORKSPACE_PATH } from "@/lib/hooks/parts";
import { ScreenHead } from "@/components/screen-head";
import { FormError } from "@/components/form-error";
import { EmptyState } from "@/components/empty-state";
import { WeaveForgeLogo } from "@/components/weave-forge-logo";
import dynamic from "next/dynamic";
import { Button } from "@/components/button";
import { RowButton, Swatch } from "@/components/controls";
import { recordDate } from "@/components/record";
import { AddButton } from "@/components/header-actions";
import type { Project } from "@weaveforge/core";
import { logToApp } from "@/lib/error-report/app-log";
import { formatError } from "@/lib/format-error";
import { projectColour, projectTint } from "../application/project-colour";
import type { ActivityItem, ActivityKind, DayGroup, ProjectOverview } from "../application/project-overview";

// Lazy: this screen sits in the root layout, which has a tight JS budget.
const ConfirmDialog = dynamic(() => import("@/components/confirm-dialog").then((m) => m.ConfirmDialog), { ssr: false });
const EntityCardMenu = dynamic(() => import("@/components/entity-card-menu").then((m) => m.EntityCardMenu), { ssr: false });

/** Set by `showNewProject`, so the screen mounts with its New project dialog open. */
let openCreateOnMount = false;

/** Leave the current project and open the New project dialog (DA-98). */
export function showNewProject(setProject: (id: string | null) => void) {
  openCreateOnMount = true;
  setProject(null);
}

/**
 * Project picker / creator. Shown when no project is selected. Choosing a
 * project scopes the whole app to it.
 */
export function ProjectsScreen() {
  const { projects, loading, current, setProject, refresh, previousId } = useProject();
  const router = useRouter();
  const { overviews, groupByDay } = useOverviews(loading ? [] : projects);
  const [name, setName] = useState("");
  const [addOpen, setAddOpen] = useState(() => openCreateOnMount);
  // Reset after mount, not in the initializer: Strict Mode runs that twice.
  useEffect(() => {
    openCreateOnMount = false;
  }, []);

  const { busy, error, submit: create } = useSubmit(async () => {
    const p = await getContainer().projects.manageProject.create({ name });
    await refresh();
    setName("");
    setAddOpen(false);
    setProject(p.id);
  });

  const {
    busy: sampleBusy,
    error: sampleError,
    submit: loadSample,
  } = useSubmit(async () => {
    const { seedSampleProject } = await import("../application/seed-sample-project");
    const { projectId } = await seedSampleProject({
      createProject: (title) => getContainer().projects.manageProject.create({ name: title }),
      seedStarterItems: async (pid) => {
        setProject(pid);
        const c = getContainer();
        await Promise.allSettled([
          c.papers.addPaper.addManual({
            title: "Attention Is All You Need",
            authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
            year: 2017,
            doi: "10.48550/arXiv.1706.03762",
            url: "https://arxiv.org/abs/1706.03762",
          }),
          c.vault.manageVaultPage.add({
            title: "Welcome to WeaveForge",
            body: "# Welcome\n\nStart writing in Markdown or switch to the pen tool for handwritten notes.\n\nLink to papers and notes with `[[Attention Is All You Need]]`.\n",
          }),
          c.experiments.manageExperiment.add({
            name: "baseline-run",
            hypothesis: "Establish a clean baseline before iterating.",
            status: "planned",
          }),
          c.logbook.addLogEntry.add({
            body: "Created sample workspace to explore papers, notes, and experiments.",
            kind: "daily",
          }),
        ]);
      },
    });
    await refresh();
    setProject(projectId);
  });

  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const { busy: removeBusy, error: removeError, submit: remove } = useSubmit(async () => {
    if (!removing) return;
    await getContainer().projects.manageProject.remove(removing.id);
    await removeLocalFolder(removing);
    if (current?.id === removing.id) setProject(null);
    setRemoving(null);
    await refresh();
  });

  const [renaming, setRenaming] = useState<Project | null>(null);
  const [newName, setNewName] = useState("");
  const { busy: renameBusy, error: renameError, submit: rename } = useSubmit(async () => {
    if (!renaming) return;
    const { renameProject } = await import("../application/rename-project");
    const projects = getContainer().projects;
    const renamed = await renameProject(renaming, newName, {
      rename: (p, name) => projects.renameProject(p, name),
    });
    if (current?.id === renaming.id && renamed.id !== renaming.id) setProject(renamed.id);
    setRenaming(null);
    await refresh();
  });

  async function setColour(p: Project, color: string | undefined) {
    const next: Project = { ...p };
    if (color) next.color = color;
    else delete next.color;
    await getContainer().projects.saveProject(next);
    await refresh();
  }

  const names = new Map(projects.map((p) => [p.id, p] as const));
  const recent = Object.values(overviews)
    .flatMap((o) => o.recent)
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  const groups = groupByDay ? groupByDay(recent, new Date()) : [];
  const openItem = (item: ActivityItem) => {
    setProject(item.projectId);
    router.push(item.openKey ? `${WORKSPACE_PATH}?open=${encodeURIComponent(item.openKey)}` : "/experiments");
  };
  const row = (item: ActivityItem, when: string) => (
    <ActivityRow key={item.path} item={item} project={names.get(item.projectId)} when={when} onOpen={() => openItem(item)} />
  );

  return (
    <section className="screen projects-screen">
      <ScreenHead>
        <AddButton label="New project" helpId="projects-new" onClick={() => setAddOpen(true)} />
      </ScreenHead>

      {removeError && <FormError>{removeError}</FormError>}
      {removing && (
        <ConfirmDialog
          title={`Delete "${removing.name}"?`}
          body="Its papers, Notes, tags, runs and report go with it, on every device. This cannot be undone."
          confirmLabel="Delete project"
          danger
          busy={removeBusy}
          requireText={removing.name}
          onConfirm={() => void remove()}
          onClose={() => setRemoving(null)}
        />
      )}

      {addOpen && (
        <Modal title="New project" onClose={() => setAddOpen(false)}>
          <form className="add-form" onSubmit={create}>
            <div className="field">
              <label htmlFor="pname">Name</label>
              <input
                id="pname"
                data-help-id="projects-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Latent Spaces Thesis"
                autoFocus
                required
              />
            </div>
            {error && <FormError>{error}</FormError>}
            <Button type="submit" variant="primary" data-help-id="projects-create" disabled={busy}>
              {busy ? "Creating…" : "Create project"}
            </Button>
          </form>
        </Modal>
      )}

      {renaming && (
        <Modal title="Rename project" onClose={() => setRenaming(null)}>
          <form className="add-form" onSubmit={rename}>
            <div className="field">
              <label htmlFor="prename">Name</label>
              <input id="prename" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus required />
            </div>
            {renameError && <FormError>{renameError}</FormError>}
            <Button type="submit" variant="primary" disabled={renameBusy}>
              {renameBusy ? "Renaming…" : "Rename"}
            </Button>
          </form>
        </Modal>
      )}

      {loading && <ScreenLoader status="Loading projects…" />}

      {!loading && projects.length === 0 && (
        <EmptyState
          variant="first-run"
          icon={<WeaveForgeLogo bare className="empty-logo" />}
          title="Welcome to WeaveForge"
          body="Create a project to keep your notes, handwriting, PDFs, papers, experiments, and writing in one local folder — or load the sample workspace to explore everything right away."
          action={
            <>
              <Button variant="primary" onClick={() => setAddOpen(true)} disabled={sampleBusy}>
                + New project
              </Button>
              <Button variant="secondary" onClick={() => void loadSample()} disabled={sampleBusy}>
                {sampleBusy ? "Loading sample…" : "Explore sample project"}
              </Button>
              {sampleError && <FormError>{sampleError}</FormError>}
            </>
          }
        />
      )}

      {!loading && projects.length > 0 && recent.length > 0 && (
        <div className="pj-strip pj-phone-only" role="group" aria-label="Continue">
          {recent.slice(0, 4).map((item) => row(item, dayLabel(item.modifiedAt)))}
        </div>
      )}

      {!loading && projects.length > 0 && (
        <div className="pj-layout">
          <ul className="project-list pj-grid">
            {projects.map((p) => (
              <ProjectCard
                key={p.id}
                project={p}
                overview={overviews[p.id]}
                isCurrent={p.id === (current?.id ?? previousId)}
                onOpen={() => setProject(p.id)}
                onRename={() => {
                  setNewName(p.name);
                  setRenaming(p);
                }}
                onDelete={() => setRemoving(p)}
                onColour={(color) => void setColour(p, color)}
              />
            ))}
          </ul>
          {groups.length > 0 && (
            <aside className="card pj-feed" aria-label="Recent activity">
              <h3 className="pj-feed-title">Recent activity</h3>
              {groups.map((g) => (
                <div key={g.label}>
                  <p className="pj-day">{g.label}</p>
                  {g.items.map((item) => row(item, timeLabel(item.modifiedAt, g.label)))}
                </div>
              ))}
            </aside>
          )}
        </div>
      )}
    </section>
  );
}

const TONES = ["1", "2", "3", "4", "5", "6"] as const;
const ICONS: Record<ActivityKind, ReactNode> = {
  paper: (
    <>
      <path d="M6 2h9l5 5v15H6z" />
      <path d="M14 2v6h6" />
    </>
  ),
  note: (
    <>
      <path d="M4 4h16v16H4z" />
      <path d="M8 9h8M8 13h8M8 17h5" />
    </>
  ),
  run: <path d="M9 3h6M10 3v6L5 20h14L14 9V3" />,
};
const COUNT_LABEL: Record<ActivityKind, string> = { paper: "papers", note: "notes", run: "runs" };

function KindIcon({ kind }: { kind: ActivityKind }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[kind]}
    </svg>
  );
}

/** One project: title and menu, next milestone, plan progress, item counts. The card's tint is its only colour mark. */
function ProjectCard({
  project: p,
  overview: o,
  isCurrent,
  onOpen,
  onRename,
  onDelete,
  onColour,
}: {
  project: Project;
  overview?: ProjectOverview | undefined;
  isCurrent: boolean;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  onColour: (color: string | undefined) => void;
}) {
  const tint = projectTint(p.color);
  return (
    <li className="project-row card entity-card pj-card" data-tag-tone={tint.tone} style={tint.style} aria-current={isCurrent || undefined}>
      <div className="pj-head">
        {/* A real button, so keyboard users reach and open it; its ::after stretches over the whole card. */}
        <span className="pj-open">
          <RowButton onClick={onOpen}>{p.name}</RowButton>
        </span>
        <EntityCardMenu
          shareable={false}
          title={p.name}
          name={p.name}
          onDelete={onDelete}
          deleteLabel="Delete project"
          extraItems={[
            { id: "rename", label: "Rename", onSelect: onRename },
            {
              id: "colour",
              label: "Colour",
              onSelect: () => {},
              submenu: () => (
                <div className="colour-menu">
                  <div className="colour-menu-row colour-menu-row-wide" role="group" aria-label="Tones">
                    {TONES.map((t) => (
                      <Swatch key={t} label={`Tone ${t}`} selected={p.color === t} colour={projectColour(t)} onClick={() => onColour(t)} />
                    ))}
                    <Swatch label="No colour" selected={!p.color} data-colour="none" onClick={() => onColour(undefined)} />
                    <label className="wf-swatch colour-menu-other" title="Other colour" data-selected={p.color?.startsWith("#") || undefined}>
                      <input
                        type="color"
                        value={p.color?.startsWith("#") ? p.color : "#7c9885"}
                        aria-label="Other colour"
                        onChange={(e) => onColour(e.target.value)}
                      />
                    </label>
                  </div>
                </div>
              ),
            },
          ]}
        />
      </div>
      {o?.next && (
        <p className="pj-next">
          Next: {o.next.title}
          {o.next.due && ` · ${dueLabel(o.next.due)}`}
        </p>
      )}
      {o && o.total > 0 && (
        <div className="pj-prog">
          <div className="progress-bar dashboard-stat-bar" role="progressbar" aria-label="Plan progress" aria-valuemin={0} aria-valuemax={o.total} aria-valuenow={o.done}>
            <span style={{ width: `${Math.round((100 * o.done) / o.total)}%` }} />
          </div>
          <small>
            {o.done}/{o.total}
          </small>
        </div>
      )}
      {o && (
        <div className="pj-counts">
          {(Object.keys(COUNT_LABEL) as ActivityKind[])
            .filter((k) => o.counts[k] > 0)
            .map((k) => (
              <span key={k} title={`${o.counts[k]} ${COUNT_LABEL[k]}`}>
                <KindIcon kind={k} />
                {o.counts[k]}
              </span>
            ))}
        </div>
      )}
    </li>
  );
}

/** A recent item; its left edge is its project's colour. */
function ActivityRow({ item, project, when, onOpen }: { item: ActivityItem; project?: Project | undefined; when: string; onOpen: () => void }) {
  const edge = projectColour(project?.color);
  return (
    <div className="pj-act" style={edge ? ({ "--status-chip": edge } as CSSProperties) : undefined}>
      <RowButton onClick={onOpen}>
        <KindIcon kind={item.kind} />
        <b>{item.title}</b>
        <time dateTime={item.modifiedAt}>{when}</time>
        <small>{project?.name ?? item.projectId}</small>
      </RowButton>
    </div>
  );
}

function dueLabel(date: string): string {
  return recordDate(date) || date;
}

/** Older items show the shared date (D-01); today's and yesterday's, under their heading, the time. */
function timeLabel(iso: string, day: DayGroup["label"]): string {
  return day === "This week" ? recordDate(iso) : new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The phone strip has no day headings: today's items show the time, older ones the date. */
function dayLabel(iso: string): string {
  return timeLabel(iso, new Date(iso).toDateString() === new Date().toDateString() ? "Today" : "This week");
}

type OverviewModule = typeof import("../application/project-overview");
interface Overviews {
  overviews: Record<string, ProjectOverview>;
  groupByDay?: OverviewModule["groupByDay"];
}

const OVERVIEW_CONCURRENCY = 4;

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Card details and recent items, read from each project folder once the list is in. The module is
 * loaded lazily (root layout budget); without a workspace folder (web) the cards show titles only.
 */
function useOverviews(projects: readonly Project[]): Overviews {
  const [state, setState] = useState<Overviews>({ overviews: {} });
  const key = projects.map((p) => p.id).join("/");
  useEffect(() => {
    if (!key) return;
    let live = true;
    void (async () => {
      try {
        const [{ activeWorkspaceFs }, mod] = await Promise.all([
          import("@/features/workspace/application/workspace-folder"),
          import("../application/project-overview"),
        ]);
        const fs = activeWorkspaceFs();
        if (!fs) return;
        // Folder names cannot hold "/", so it splits the key back into ids safely.
        const ids = key.split("/");
        const loaded = await mapLimit(ids, OVERVIEW_CONCURRENCY, (id) =>
          mod.loadOverview(fs, { id }).catch(() => null),
        );
        if (!live) return;
        const overviews: Record<string, ProjectOverview> = {};
        ids.forEach((id, i) => {
          const o = loaded[i];
          if (o) overviews[id] = o;
        });
        setState({ overviews, groupByDay: mod.groupByDay });
      } catch (err) {
        logToApp({
          level: "warn",
          source: "projects",
          message: "Could not load project overviews",
          detail: formatError(err),
        });
      }
    })();
    return () => {
      live = false;
    };
  }, [key]);
  return state;
}

/**
 * Move the project's workspace folder to the trash too and forget its workspace snapshot; the row is
 * already gone, so a failure only warns.
 */
async function removeLocalFolder(project: { id: string; name: string }): Promise<void> {
  const [{ activeWorkspaceFs }, { removeProjectFolder }, { dropSnapshot }] = await Promise.all([
    import("@/features/workspace/application/workspace-folder"),
    import("@/features/workspace/application/parts"),
    import("@/features/editor-workspace/ui/workspace-screen-support"),
  ]);
  dropSnapshot(globalThis.localStorage, project.id);
  const fs = activeWorkspaceFs();
  if (!fs) return;
  await removeProjectFolder(fs, project).catch((e) => console.warn("project folder not removed", e));
}
