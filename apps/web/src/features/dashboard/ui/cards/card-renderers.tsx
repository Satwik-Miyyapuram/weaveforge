"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import type { DashboardCardType, DashboardLayoutItem, Member } from "@weaveforge/core";
import { Select } from "@/components/select";
import { Button } from "@/components/button";
import { NavIcon } from "@/app/nav-icon";
import type { DashboardStats, SupervisionStats } from "../../application/parts";
import type { ChipState } from "../../application/home-header";
import { attentionRows, logDate, progressChips, type StateChip } from "../../application/home-cards";
import { usePendingSuggestions } from "../use-pending-suggestions";

export interface CardRenderProps {
  stats: DashboardStats;
  supervision: SupervisionStats | null;
  item: DashboardLayoutItem;
  supervisees: Member[];
  onSuperviseeConfig?: (memberId: string) => void;
  contentReady?: boolean;
}

function ProgressTile({
  done,
  total,
  pct,
  href,
  label,
  short,
  animateProgress,
}: {
  done: number;
  total: number;
  pct: number;
  href: string;
  /** Says what is counted, when "done / total" alone would not. */
  label?: ReactNode;
  short?: boolean;
  animateProgress?: boolean;
}) {
  const [barWidth, setBarWidth] = useState(animateProgress ? 0 : pct);
  useEffect(() => {
    if (!animateProgress) {
      setBarWidth(pct);
      return;
    }
    setBarWidth(0);
    const id = requestAnimationFrame(() => setBarWidth(pct));
    return () => cancelAnimationFrame(id);
  }, [animateProgress, pct]);

  return (
    <Link href={href} className="dashboard-stat-link">
      <div className="dashboard-stat-row">
        <span className="dashboard-stat-count">{label ?? `${done} / ${total}`}</span>
        <strong className="dashboard-stat-pct">{pct}%</strong>
      </div>
      {!short && (
        <div className="progress-bar dashboard-stat-bar" aria-hidden>
          <span style={{ width: `${barWidth}%` }} />
        </div>
      )}
    </Link>
  );
}

function listItemLimit(height: number): number {
  return Math.max(1, height - 1);
}

function Chips({ chips }: { chips: readonly StateChip[] }) {
  return (
    <div className="hg-chips">
      {chips.map((c) => (
        <span key={c.label} className="state-chip" data-state={c.state}>
          {c.label}
        </span>
      ))}
    </div>
  );
}

/** A big number, what it counts, and a chip under it (Reading queue, Library). */
function BigStat({ href, value, caption, chip }: { href: string; value: number; caption: string; chip?: StateChip }) {
  return (
    <Link href={href} className="dashboard-stat-link hg-stat">
      <strong className="hg-stat-n">{value}</strong>
      <span className="muted">{caption}</span>
      {chip && <Chips chips={[chip]} />}
    </Link>
  );
}

function NeedsAttention({ items, limit }: { items: DashboardStats["attention"]; limit: number }) {
  // The card's height sets how many rows fit; the rest wait behind "Show all",
  // which scrolls inside the card rather than growing it past a phone screen.
  const rows = attentionRows(items, usePendingSuggestions());
  const [all, setAll] = useState(false);
  if (rows.length === 0) return <p className="muted dashboard-card-empty">Nothing needs attention.</p>;
  const visible = all ? rows : rows.slice(0, limit);
  const hidden = rows.length - visible.length;
  return (
    <ul className={all ? "hg-list dashboard-list--all" : "hg-list"}>
      {visible.map((r) => (
        <li key={`${r.href}:${r.label}`}>
          <Link href={r.href} className="hg-row" data-state={r.state}>
            <NavIcon name={r.icon} />
            <span className="hg-t" title={r.label}>{r.label}</span>
            <span className="hg-act">{r.action}</span>
          </Link>
        </li>
      ))}
      {hidden > 0 && (
        <li className="dashboard-list-more">
          <Button variant="link" onClick={() => setAll(true)}>
            Show all ({rows.length})
          </Button>
        </li>
      )}
    </ul>
  );
}

type CardRenderer = (props: CardRenderProps) => ReactNode;

/** A progress tile for one of the stats' progress figures, linking to its page. */
function progressRenderer(key: "reading" | "report" | "plan", href: string): CardRenderer {
  return function ProgressCard({ stats, item, contentReady }) {
    const { done, total, pct } = stats[key];
    return (
      <ProgressTile
        done={done}
        total={total}
        pct={pct}
        href={href}
        short={item.h < 2}
        animateProgress={contentReady}
      />
    );
  };
}

/** OCP: new cards register one renderer entry + one CardDef. */
const CARD_RENDERERS: Record<DashboardCardType, CardRenderer> = {
  "reading-progress": ({ stats }) => (
    <BigStat href="/papers" value={stats.reading.total - stats.reading.done} caption="unread" />
  ),
  "report-progress": progressRenderer("report", "/report"),
  "plan-progress": ({ stats }) => (
    <Link href="/plan" className="dashboard-stat-link">
      <div className="hg-prog">
        <span className="hg-prog-l">
          <span className="muted">Plan</span>
          <strong>{`${stats.plan.done} of ${stats.plan.total}`}</strong>
        </span>
        <span className="progress-bar hg-prog-bar" aria-hidden>
          <span style={{ width: `${stats.plan.pct}%` }} />
        </span>
      </div>
      <Chips chips={progressChips(stats)} />
    </Link>
  ),
  // Reads like the other progress cards, and names what it counts (DA-127).
  "experiments-summary": ({ stats, item, contentReady }) => {
    const { done, total, pct, running } = stats.experiments;
    return (
      <ProgressTile
        done={done}
        total={total}
        pct={pct}
        href="/experiments"
        label={
          <>
            {`${done} of ${total} done`}
            <span className="dashboard-stat-extra">{` · ${running} running`}</span>
          </>
        }
        short={item.h < 2}
        animateProgress={contentReady}
      />
    );
  },
  "needs-attention": ({ stats, item }) => <NeedsAttention items={stats.attention} limit={listItemLimit(item.h)} />,
  "recent-log": ({ stats }) => {
    const entry = stats.recentLog[0];
    if (!entry) return <p className="muted dashboard-card-empty">No log entries yet.</p>;
    return (
      <Link href={entry.href} className="dashboard-stat-link hg-log">
        <span className="muted">{logDate(entry.date)}</span>
        <strong className="hg-log-t" title={entry.preview}>{entry.preview}</strong>
      </Link>
    );
  },
  "library-snapshot": ({ stats }) => (
    <BigStat
      href={stats.library.href}
      value={stats.library.papers}
      caption="papers"
      chip={{ label: `${stats.reading.done} read`, state: "done" }}
    />
  ),
  "top-tags": ({ stats, item }) =>
    stats.topTags.length === 0 ? (
      <p className="muted dashboard-card-empty">No tags yet.</p>
    ) : (
      <ul className="dashboard-list">
        {stats.topTags.slice(0, listItemLimit(item.h)).map((t) => (
          <li key={t.name}>
            <Link href="/graph" className="dashboard-list-row">
              <span>{t.name}</span>
              <span className="muted">{t.count}</span>
            </Link>
          </li>
        ))}
      </ul>
    ),
  "team-roster": ({ supervision }) =>
    !supervision || supervision.roster.length === 0 ? (
      <p className="muted dashboard-card-empty">Nobody to supervise.</p>
    ) : (
      <ul className="dashboard-list">
        {supervision.roster.map((s) => (
          <li key={s.member.id}>
            <Link href={`/supervision?member=${s.member.id}`} className="dashboard-list-row">
              <span className="dashboard-roster-name">
                {s.member.fullName || s.member.email}
              </span>
              <span className="muted">{s.statusLabel}</span>
            </Link>
          </li>
        ))}
      </ul>
    ),
  "team-attention": ({ supervision, item }) =>
    !supervision || supervision.teamAttention.length === 0 ? (
      <p className="muted dashboard-card-empty">No team issues.</p>
    ) : (
      <ul className="dashboard-list">
        {supervision.teamAttention.slice(0, listItemLimit(item.h)).map((a) => (
          <li key={`${a.memberId}:${a.label}`}>
            <Link href={a.href} className="dashboard-list-row">
              <span>{a.label}</span>
              <span className="dashboard-list-arrow" aria-hidden>→</span>
            </Link>
          </li>
        ))}
      </ul>
    ),
  "supervisee-snapshot": ({ supervision, item, supervisees, onSuperviseeConfig }) => {
    const memberId =
      (item.config?.memberId as string | undefined) ?? supervisees[0]?.id;
    const member = supervisees.find((m) => m.id === memberId);
    const summary = supervision?.roster.find((r) => r.member.id === memberId);
    if (!member || !summary) {
      return <p className="muted dashboard-card-empty">Select a student.</p>;
    }
    const picker = supervisees.length > 1 && onSuperviseeConfig;
    return (
      <div className="dashboard-supervisee">
        {picker ? (
          <div
            className="dashboard-supervisee-select-wrap"
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <Select
              className="dashboard-supervisee-select"
              value={memberId}
              onChange={(e) => onSuperviseeConfig(e.target.value)}
              aria-label="Select student"
            >
              {supervisees.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.fullName || m.email}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {/* The whole card opens the student (the link's ::after covers it). */}
        <Link href={`/supervision?member=${member.id}`} className="dashboard-stat-link dashboard-supervisee-link">
          {picker ? null : (
            <p className="dashboard-supervisee-name" title={member.fullName || member.email}>{member.fullName || member.email}</p>
          )}
          <p className="dashboard-card-meta">
            Milestones: {summary.milestonesDone}/{summary.milestonesTotal}
          </p>
          {summary.lastLogDate && (
            <p className="muted dashboard-supervisee-meta">Last log: {summary.lastLogDate}</p>
          )}
        </Link>
      </div>
    );
  },
};

/** What a card's head carries beyond its label: a tint, and a link to its page. */
export interface CardHead {
  state?: ChipState;
  link?: { label: string; href: string };
}

const CARD_HEADS: Partial<Record<DashboardCardType, CardHead>> = {
  "needs-attention": { state: "attention" },
  "plan-progress": { link: { label: "Plan", href: "/plan" } },
  "recent-log": { link: { label: "Log", href: "/log" } },
};

export function cardHead(type: DashboardCardType): CardHead {
  return CARD_HEADS[type] ?? {};
}

export function renderDashboardCard(
  type: DashboardCardType,
  props: CardRenderProps,
): ReactNode {
  const render = CARD_RENDERERS[type];
  if (!render) {
    return <p className="muted dashboard-card-empty">Unknown card type.</p>;
  }
  return render(props);
}
