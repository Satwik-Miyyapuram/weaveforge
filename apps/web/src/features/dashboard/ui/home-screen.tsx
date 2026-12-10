"use client";

/**
 * 0.9.12 Home: the project's first screen. One column of widgets the user
 * orders and switches in Customize; the order lives in the workspace settings.
 */
import Link from "next/link";
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { DashboardCardType } from "@weaveforge/core";
import { useProfile, useSupervisees } from "@/features/org/profile";
import { useProject } from "@/features/projects";
import { NavIcon } from "@/app/nav-icon";
import { Button } from "@/components/button";
import { Switch } from "@/components/controls";
import { Markdown } from "@/components/markdown/markdown";
import { Menu } from "@/components/menu";
import { Popover } from "@/components/popover";
import { ScreenHead } from "@/components/screen-head";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { useWikilinkNavigation } from "@/lib/hooks/use-cite-links";
import { useRouter } from "next/navigation";

import type { DashboardStats, SupervisionStats } from "../application/parts";
import {
  homeWidgetLabel,
  moveHomeWidget,
  toggleHomeWidget,
  useHomeFocus,
  useHomeWidgets,
  type HomeWidget,
  type HomeWidgetId,
} from "../application/home-widgets";
import { homeGreeting } from "../application/home-greeting";
import { listOpened, type OpenedKind } from "../application/recent-opened";
import { useDashboardStats } from "./use-dashboard-stats";

const CARDS: readonly DashboardCardType[] = [
  "plan-progress", "reading-progress", "experiments-summary", "needs-attention", "recent-log", "library-snapshot", "top-tags",
];
const TEAM_CARDS: readonly DashboardCardType[] = [...CARDS, "team-roster"];
const KIND_ICON: Record<OpenedKind, string> = { paper: "book", note: "notes", experiment: "flask" };

export function HomeScreen() {
  const { current: project } = useProject();
  const { profile } = useProfile();
  const supervisees = useSupervisees();
  const supervises = supervisees.length > 0;
  const { stats, supervision, statsLoading, statsError } = useDashboardStats(supervises ? TEAM_CARDS : CARDS, supervisees);
  const [widgets, setWidgets] = useHomeWidgets(supervises);
  const [customizing, setCustomizing] = useState(false);
  const router = useRouter();
  const now = new Date();

  return (
    <section className="screen dashboard-screen home-screen">
      <ScreenHead
        eyebrow="Overview"
        title={customizing ? "Customize Home" : (project?.name ?? "Home")}
        note={
          <p className="muted home-subtitle">
            <span className="home-subtitle-long">{customizing ? "Drag ⋮⋮ to reorder, switch to show · saved to this workspace" : homeGreeting(now, profile?.fullName)}</span>
            <span className="home-subtitle-short">{customizing ? "Drag to reorder, switch to show." : homeGreeting(now, profile?.fullName, true)}</span>
          </p>
        }
      >
        {!customizing ? (
          <>
            <Button variant="ghost" onClick={() => setCustomizing(true)}>Customize</Button>
            <Popover label={<><span aria-hidden>+</span><span className="home-btn-text"> Quick add</span></>} ariaLabel="Quick add" align="right">
              {(close) => (
                <Menu
                  onClose={close}
                  ariaLabel="Quick add"
                  items={[
                    { id: "paper", label: "Paper", icon: <NavIcon name="book" />, onSelect: () => router.push("/papers") },
                    { id: "note", label: "Note", icon: <NavIcon name="notes" />, onSelect: () => router.push("/notes") },
                    { id: "log", label: "Log entry", icon: <NavIcon name="pencil" />, onSelect: () => router.push("/log") },
                  ]}
                />
              )}
            </Popover>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setWidgets(null)}>Reset</Button>
            <Button variant="primary" onClick={() => setCustomizing(false)}>Done</Button>
          </>
        )}
      </ScreenHead>
      {statsError && <p className="error dashboard-inline-error" role="alert">{statsError}</p>}

      {customizing ? (
        <HomeCustomize widgets={widgets} onChange={setWidgets} />
      ) : statsLoading ? (
        <ScreenLoader status="Loading Home…" compact />
      ) : (
        <div className="home-widgets">
          {widgets.filter((w) => w.on).map((w) => (
            <HomeWidgetBox key={w.id} id={w.id} stats={stats} supervision={supervision} projectId={project?.id ?? null} />
          ))}
        </div>
      )}
    </section>
  );
}

function Box({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="dashboard-card home-box">
      <div className="home-box-head">
        <h2 className="dashboard-card-heading">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Row({ icon, href, children, action }: { icon: string; href: string; children: ReactNode; action?: string }) {
  return (
    <li>
      <Link href={href} className="dashboard-list-row home-row">
        <span className="home-row-text"><NavIcon name={icon} /> {children}</span>
        {action && <span className="home-row-action">{action} →</span>}
      </Link>
    </li>
  );
}

function HomeWidgetBox({
  id,
  stats,
  supervision,
  projectId,
}: {
  id: HomeWidgetId;
  stats: DashboardStats;
  supervision: SupervisionStats | null;
  projectId: string | null;
}) {
  const unread = stats.reading.total - stats.reading.done;
  const library = `Library: ${stats.library.papers} papers · ${stats.library.edges} links · ${stats.library.lists} lists`;
  switch (id) {
    case "continue": {
      const items = projectId ? listOpened(projectId) : [];
      if (items.length === 0) return null;
      return (
        <Box title="Continue">
          <ul className="dashboard-list home-continue">
            {items.map((i) => (
              <Row key={i.href} icon={KIND_ICON[i.kind]} href={i.href}>{i.title}</Row>
            ))}
          </ul>
        </Box>
      );
    }
    case "focus":
      return <FocusBox />;
    case "attention":
    case "deadlines":
      return (
        <Box title={homeWidgetLabel(id)}>
          {stats.attention.length === 0 ? (
            <p className="muted dashboard-card-empty">Nothing due.</p>
          ) : (
            <ul className="dashboard-list">
              {stats.attention.map((a) => <Row key={a.href + a.label} icon="flag" href={a.href} action="Open">{a.label}</Row>)}
            </ul>
          )}
        </Box>
      );
    case "team":
      return (
        <Box title="Your students">
          {!supervision || supervision.roster.length === 0 ? (
            <p className="muted dashboard-card-empty">Nobody to supervise.</p>
          ) : (
            <ul className="dashboard-list">
              {supervision.roster.map((s) => (
                <Row key={s.member.id} icon="people" href={`/supervision?member=${s.member.id}`}>
                  {s.member.fullName || s.member.email}
                  <span className="muted"> · {s.statusLabel}</span>
                </Row>
              ))}
            </ul>
          )}
        </Box>
      );
    case "progress":
      return (
        <Box title="Progress">
          {stats.plan.total === 0 ? (
            <ul className="dashboard-list"><Row icon="calendar" href="/plan" action="Open">Set up a plan</Row></ul>
          ) : (
            <Link href="/plan" className="dashboard-stat-link home-progress">
              <div className="progress-bar dashboard-stat-bar"><span style={{ width: `${stats.plan.pct}%` }} /></div>
              <span className="dashboard-stat-caption">
                Plan {stats.plan.done}/{stats.plan.total} · {stats.experiments.total} runs
                {stats.report.total === 0 && " · no report"}
              </span>
            </Link>
          )}
          <ul className="dashboard-list">
            <Row icon="list" href="/papers" action="Triage">Reading queue: {unread} unread</Row>
          </ul>
          <p className="muted dashboard-stat-caption home-library">{library}</p>
        </Box>
      );
    case "pinned":
      // Nothing can be pinned yet, so the widget stays hidden (mock B).
      return null;
    case "recent-log":
      return <RecentLogBox stats={stats} />;
    case "reading-queue":
      return (
        <Box title="Reading queue">
          <ul className="dashboard-list"><Row icon="list" href="/papers" action="Triage">{unread} unread</Row></ul>
        </Box>
      );
    case "quick-note":
      return (
        <Box title="Quick note">
          <ul className="dashboard-list"><Row icon="notes" href="/notes" action="Write">New note</Row></ul>
        </Box>
      );
    case "library":
      return <Box title="Library stats"><p className="dashboard-card-empty">{library}</p></Box>;
    case "experiments":
      return (
        <Box title="Experiments">
          <ul className="dashboard-list">
            <Row icon="flask" href="/experiments" action="Open">
              {stats.experiments.done}/{stats.experiments.total} done · {stats.experiments.running} running
            </Row>
          </ul>
        </Box>
      );
    case "check-in":
      return (
        <Box title="Check-in">
          <ul className="dashboard-list"><Row icon="pencil" href="/log" action="Write">Weekly check-in</Row></ul>
        </Box>
      );
    case "graph-peek":
      return (
        <Box title="Graph peek">
          {stats.topTags.length === 0 ? (
            <ul className="dashboard-list"><Row icon="graph" href="/graph" action="Open">Graph</Row></ul>
          ) : (
            <ul className="dashboard-list">
              {stats.topTags.slice(0, 5).map((t) => (
                <Row key={t.name} icon="graph" href="/graph">{t.name}<span className="muted"> · {t.count}</span></Row>
              ))}
            </ul>
          )}
        </Box>
      );
  }
}

function FocusBox() {
  const [focus, setFocus] = useHomeFocus();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Box title="This week's focus">
      {draft === null ? (
        <button type="button" className="home-focus" onClick={() => setDraft(focus)}>
          {focus || <span className="muted">Write one line for this week…</span>}
        </button>
      ) : (
        <input
          className="home-focus-input"
          aria-label="This week's focus"
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onBlur={() => { setFocus(draft); setDraft(null); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setDraft(null);
          }}
        />
      )}
    </Box>
  );
}

function RecentLogBox({ stats }: { stats: DashboardStats }) {
  const { resolveWikilink, onWikilinkClick } = useWikilinkNavigation();
  const options = useMemo(() => ({ resolveWikilink }), [resolveWikilink]);
  return (
    <Box title="Recent log" action={<Link href="/log" className="home-row-action">Open log →</Link>}>
      {stats.recentLog.length === 0 ? (
        <p className="muted dashboard-card-empty">No log entries yet.</p>
      ) : (
        <div className="wikilink-markdown-scope home-log" onClick={onWikilinkClick}>
          {stats.recentLog.slice(0, 2).map((e) => (
            <article key={e.id} className="home-log-entry">
              <span className="dashboard-log-date">{e.date}</span>
              {/* A snapshot saved before 0.9.12 has no body. */}
              <Markdown options={options}>{e.body ?? e.preview}</Markdown>
            </article>
          ))}
        </div>
      )}
    </Box>
  );
}

/** One list: drag ⋮⋮ to reorder (mouse or touch), switch to show. */
function HomeCustomize({ widgets, onChange }: { widgets: HomeWidget[]; onChange: (next: HomeWidget[]) => void }) {
  const listRef = useRef<HTMLUListElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);

  const startDrag = (index: number) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    let from = index;
    let list = widgets;
    setDragging(from);
    const move = (ev: PointerEvent) => {
      const rows = [...(listRef.current?.children ?? [])] as HTMLElement[];
      const to = rows.findIndex((r) => {
        const b = r.getBoundingClientRect();
        return ev.clientY >= b.top && ev.clientY < b.bottom;
      });
      if (to < 0 || to === from) return;
      list = moveHomeWidget(list, from, to);
      from = to;
      setDragging(to);
      onChange(list);
    };
    const up = () => {
      setDragging(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <section className="dashboard-card home-box home-customize">
      <ul ref={listRef} className="dashboard-list">
        {widgets.map((w, i) => (
          <li key={w.id} className={dragging === i ? "home-custom-row is-dragging" : "home-custom-row"}>
            <span className="home-drag muted" aria-hidden onPointerDown={startDrag(i)}>⋮⋮</span>
            <span className="home-custom-label">
              {homeWidgetLabel(w.id)}
              {w.id === "pinned" && <span className="muted"> · shows once you pin</span>}
            </span>
            <Switch checked={w.on} label={homeWidgetLabel(w.id)} onChange={() => onChange(toggleHomeWidget(widgets, w.id))} />
          </li>
        ))}
      </ul>
    </section>
  );
}
