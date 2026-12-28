"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  type LabSnapshot,
  type LogEntry,
  type Member,
  type Milestone,
} from "@weaveforge/core";
import { ScreenHead } from "@/components/screen-head";
import { EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { getContainer } from "@/bootstrap";
import { useProfile, useSupervisees } from "./profile-provider";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { formatError } from "@/lib/format-error";
import { memberInitials } from "@/lib/member-initials";
import { Select } from "@/components/select";
import { FormError } from "@/components/form-error";
import { statusLabel } from "@/components/status-select";
import { RowButton } from "@/components/controls";
import { Button } from "@/components/button";
import { CommentsToggle } from "@/features/sharing";
import { Markdown, MarkdownInline } from "@/components/markdown/markdown";
import { MoreMenu } from "@/components/header-actions";
import { recentCheckIns, weekDays, weekMarks } from "./supervision-week";
import { noStudentsBody } from "./supervision-copy";
import { useCapability } from "@/deployment/capabilities";

/**
 * Supervisor view: browse the people beneath you and follow their published
 * lab snapshots (preferred) plus live plan/logbook — read only, and separate
 * from your own projects.
 */
export function SupervisionScreen() {
  const router = useRouter();
  const hasOrgs = useCapability("org");
  const { profile, loading, error } = useProfile();
  const searchParams = useSearchParams();
  const memberFromUrl = searchParams.get("member");

  const supervisees = useSupervisees();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    if (memberFromUrl && supervisees.some((m) => m.id === memberFromUrl)) {
      setSelectedId(memberFromUrl);
      return;
    }
    setSelectedId((prev) => prev ?? supervisees[0]?.id ?? null);
  }, [memberFromUrl, supervisees]);

  const week = useTeamWeek(supervisees);

  if (loading) {
    return (
      <section className="screen">
        <ScreenLoader status="Loading supervision…" />
      </section>
    );
  }

  if (!profile && error) {
    return (
      <section className="screen">
        <p className="muted">Could not load your profile: {error}</p>
      </section>
    );
  }

  if (!profile) {
    return (
      <section className="screen">
        <p className="muted">You don&rsquo;t supervise anyone.</p>
      </section>
    );
  }

  const selected = supervisees.find((m) => m.id === selectedId) ?? null;
  const selectedWeek = selected ? week.find((w) => w.member.id === selected.id) : undefined;
  const n = supervisees.length;
  const fresh = week.flatMap((w) => recentCheckIns(w.checkIns, new Date()).map((c) => ({ ...c, member: w.member })));
  const k = fresh.length;

  return (
    <section className="screen superv-screen">
      <ScreenHead
        title="Supervision"
        eyebrow={`${n} ${n === 1 ? "student" : "students"}${k > 0 ? ` · ${k} new check-in${k === 1 ? "" : "s"}` : ""}`}
      >
        <MoreMenu items={[
          // Invites live in Settings → Organization, which exists only with organizations.
          ...(hasOrgs ? [{ id: "invite", label: "Invite", onSelect: () => router.push("/settings#settings-org") }] : []),
          ...(supervisees.length > 0 ? [{ id: "sharing", label: "Sharing", onSelect: () => router.push("/shared") }] : []),
        ]} />
      </ScreenHead>
      {supervisees.length === 0 ? (
        <EmptyState
          variant="first-run"
          icon={<NavIcon name="flag" />}
          title="No students yet"
          body={noStudentsBody(hasOrgs)}
          action={
            <Button variant="primary" href="/shared">
              Open sharing
            </Button>
          }
        />
      ) : (
        <>
        <SupervisionOverview week={week} fresh={fresh} onOpen={setSelectedId} />
        <div className="superv-layout">
          <nav className="card superv-team" aria-label="Your team">
            <h3 className="superv-team-head">Your team</h3>
            <ul>
              {supervisees.map((m) => (
                <li key={m.id} style={{ paddingLeft: depthOf(m, supervisees) * 18 }}>
                  <RowButton
                    current={m.id === selectedId}
                    onClick={() => setSelectedId(m.id)}
                  >
                    <span className={`superv-avatar superv-avatar--${m.role}`} aria-hidden>{initials(m)}</span>
                    <span className="superv-team-info">
                      <span className="superv-team-name" title={m.fullName || m.email || "Unnamed"}>{m.fullName || m.email || "Unnamed"}</span>
                    </span>
                  </RowButton>
                </li>
              ))}
            </ul>
          </nav>
          {selected && <SuperviseePanel key={selected.id} member={selected} prefetched={selectedWeek} />}
        </div>
        </>
      )}
    </section>
  );
}

interface StudentWeek {
  member: Member;
  milestones: Milestone[];
  logs: LogEntry[];
  checkIns: LabSnapshot[];
  loaded: boolean;
}

/** Every student's milestones, logs and check-ins, for the overview and detail panel. */
function useTeamWeek(supervisees: Member[]): StudentWeek[] {
  const [week, setWeek] = useState<StudentWeek[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all(
      supervisees.map(async (member) => {
        try {
          const [milestones, logs, checkIns] = await getContainer().org.loadSupervisee(member.id);
          return { member, milestones, logs, checkIns, loaded: true };
        } catch {
          return { member, milestones: [], logs: [], checkIns: [], loaded: false };
        }
      }),
    ).then((rows) => {
      if (live) setWeek(rows);
    });
    return () => {
      live = false;
    };
  }, [supervisees]);
  return week;
}

/** Mock B's top half: this week's check-ins to read, then a Monday-to-Friday grid per student. */
function SupervisionOverview({
  week,
  fresh,
  onOpen,
}: {
  week: StudentWeek[];
  fresh: (LabSnapshot & { member: Member })[];
  onOpen: (id: string) => void;
}) {
  const days = weekDays(new Date());
  const isos = days.map((d) => d.iso);
  return (
    <div className="superv-overview">
      {fresh.length > 0 && (
        <>
          <h2 className="superv-section-title">
            Check-ins this week <span className="muted">{fresh.length}</span>
          </h2>
          <ul className="superv-waiting">
            {fresh.map((c) => (
              <li key={c.id} className="superv-waiting-row">
                <span className={`superv-avatar superv-avatar--${c.member.role}`} aria-hidden>{initials(c.member)}</span>
                <span className="superv-team-info">
                  <span className="superv-team-name">{c.title}</span>
                  <span className="muted superv-meta">{c.member.fullName || c.member.email}</span>
                </span>
                <Button onClick={() => onOpen(c.member.id)}>Open</Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2 className="superv-section-title">This week</h2>
      <div className="card superv-week" role="table" aria-label="This week">
        <span className="superv-week-head" role="columnheader" />
        {days.map((d) => (
          <span key={d.iso} className={`superv-week-head${d.today ? " is-today" : ""}`} role="columnheader">
            {d.label}
          </span>
        ))}
        {week.map((w) => {
          const marks = weekMarks(w.logs, w.checkIns, isos);
          return (
            <div key={w.member.id} className="superv-week-row" role="row">
              <span className="superv-week-who" role="rowheader">
                <span className={`superv-avatar superv-avatar--${w.member.role}`} aria-hidden>{initials(w.member)}</span>
                <span className="superv-team-info">
                  <Button variant="link" onClick={() => onOpen(w.member.id)}>
                    <span className="superv-team-name">{w.member.fullName || w.member.email || "Unnamed"}</span>
                  </Button>
                  <span className="muted superv-meta">{w.member.role}</span>
                </span>
              </span>
              {days.map((d) => (
                <span
                  key={d.iso}
                  className={`superv-week-cell${d.today ? " is-today" : ""}`}
                  role="cell"
                  onClick={() => onOpen(w.member.id)}
                  style={{ cursor: "pointer" }}
                >
                  {marks.get(d.iso)?.map((m) => (
                    <span key={m.label} className="state-chip" data-state={m.tone === "checkin" ? "done" : "idle"}>{m.label}</span>
                  ))}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** What a Live or Snapshot badge means, for its tooltip. */
function sourceTitle(frozen: boolean): string {
  return frozen ? "Snapshot: as the student published it" : "Live: current data, not a published snapshot";
}

/** How far below the nearest supervisee without a supervisor in this list. */
function depthOf(member: Member, all: Member[]): number {
  let depth = 0;
  let cur = member;
  const byId = new Map(all.map((m) => [m.id, m]));
  while (cur.supervisorId && byId.has(cur.supervisorId) && depth < 8) {
    cur = byId.get(cur.supervisorId)!;
    depth++;
  }
  return depth;
}

function initials(member: Member): string {
  return memberInitials(member.fullName, member.email);
}

function SuperviseePanel({ member, prefetched }: { member: Member; prefetched?: StudentWeek }) {
  const [milestones, setMilestones] = useState<Milestone[]>(() => prefetched?.loaded ? prefetched.milestones : []);
  const [logs, setLogs] = useState<LogEntry[]>(() => prefetched?.loaded ? prefetched.logs : []);
  const [snapshots, setSnapshots] = useState<LabSnapshot[]>(() => prefetched?.loaded ? prefetched.checkIns : []);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(() => prefetched?.loaded ? (prefetched.checkIns[0]?.id ?? null) : null);
  const [loading, setLoading] = useState(() => !prefetched?.loaded);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ms, ls, snaps] = await getContainer().org.loadSupervisee(member.id);
      setMilestones(ms);
      setLogs(ls);
      setSnapshots(snaps);
      setSelectedSnapshotId(snaps[0]?.id ?? null);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setLoading(false);
    }
  }, [member.id]);

  useEffect(() => {
    if (prefetched?.loaded) {
      setMilestones(prefetched.milestones);
      setLogs(prefetched.logs);
      setSnapshots(prefetched.checkIns);
      setSelectedSnapshotId((prev) => prev ?? prefetched.checkIns[0]?.id ?? null);
      setLoading(false);
      setError(null);
      return;
    }
    void load();
  }, [load, prefetched]);

  if (loading) return <ScreenLoader status={`Loading ${member.fullName || member.email}…`} compact />;
  if (error) return <FormError>{error}</FormError>;

  const selectedSnapshot = snapshots.find((s) => s.id === selectedSnapshotId) ?? null;
  const showFrozen = selectedSnapshot != null;
  const displayMilestones = showFrozen ? selectedSnapshot.content.milestones : milestones;
  const displayLogs = showFrozen ? selectedSnapshot.content.logs : logs;

  return (
    <div className="superv-panels">
      <div className="card add-form superv-snapshots">
        <h3 className="settings-group">Check-ins ({snapshots.length})</h3>
        {snapshots.length === 0 ? (
          <p className="muted">
            No check-ins yet. Live plan and logbook are shown below until they send one.
          </p>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <label className="muted superv-reviewing" htmlFor="superv-snapshot">
                Reviewing
              </label>
              <div className="wf-seg" role="group" aria-label="View mode">
                <Button
                  variant={showFrozen && selectedSnapshotId === snapshots[0]?.id ? "primary" : "ghost"}
                  size="sm"
                  onClick={() => setSelectedSnapshotId(snapshots[0]?.id ?? null)}
                >
                  Latest check-in
                </Button>
                <Button
                  variant={!showFrozen ? "primary" : "ghost"}
                  size="sm"
                  onClick={() => setSelectedSnapshotId(null)}
                >
                  Live workspace
                </Button>
              </div>
            </div>
            {snapshots.length > 1 && (
              <Select
                id="superv-snapshot"
                value={selectedSnapshotId ?? ""}
                onChange={(event) => setSelectedSnapshotId(event.target.value || null)}
                aria-label="Past check-ins"
              >
                {!showFrozen && <option value="">Choose a past check-in…</option>}
                {snapshots.map((snap) => (
                  <option key={snap.id} value={snap.id}>
                    {snap.title} · {snap.publishedAt.slice(0, 10)}
                  </option>
                ))}
              </Select>
            )}
            {selectedSnapshot?.content.aiAssisted !== undefined && (
              <p className="muted superv-meta">
                AI-assisted: {selectedSnapshot.content.aiAssisted} accepted{" "}
                {selectedSnapshot.content.aiAssisted === 1 ? "suggestion" : "suggestions"}
              </p>
            )}
            {selectedSnapshot?.note && (
              <div className="superv-note">
                <span className="superv-note-label">Note from {member.fullName?.split(" ")[0] || "them"}</span>
                <Markdown className="superv-body">{selectedSnapshot.note}</Markdown>
              </div>
            )}
            {selectedSnapshot && (
              <CommentsToggle
                variant="detail"
                resourceType="lab_snapshot"
                resourceId={selectedSnapshot.id}
                canComment
              />
            )}
          </>
        )}
      </div>

      <div className="card add-form">
        <h3 className="settings-group superv-panel-head">
          <span>Milestones ({displayMilestones.length})</span>
          <span
            className={`superv-source superv-source--${showFrozen ? "snapshot" : "live"}`}
            title={sourceTitle(showFrozen)}
          >
            {showFrozen ? "Snapshot" : "Live"}
          </span>
        </h3>
        {displayMilestones.length === 0 ? (
          <p className="muted">No milestones yet.</p>
        ) : (
          <ul className="superv-list">
            {displayMilestones.map((m) => (
              <li key={m.id} className="superv-item">
                <div className="superv-item-head">
                  <span className="superv-item-title"><MarkdownInline>{m.title}</MarkdownInline></span>
                  <span className={`superv-status s-${m.status}`}>{statusLabel(m.status)}</span>
                </div>
                {"targetDate" in m && m.targetDate && (
                  <span className="muted superv-meta">Target date {m.targetDate}</span>
                )}
                {"description" in m && m.description && (
                  <Markdown className="superv-body">{m.description}</Markdown>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card add-form">
        <h3 className="settings-group superv-panel-head">
          <span>Logbook ({displayLogs.length})</span>
          <span
            className={`superv-source superv-source--${showFrozen ? "snapshot" : "live"}`}
            title={sourceTitle(showFrozen)}
          >
            {showFrozen ? "Snapshot" : "Live"}
          </span>
        </h3>
        {displayLogs.length === 0 ? (
          <p className="muted">No log entries yet.</p>
        ) : (
          <ul className="superv-list">
            {displayLogs.map((l) => (
              <li key={l.id} className="superv-item superv-log-item">
                <time className="superv-log-date">{l.entryDate}</time>
                <div>
                  <span className={`superv-status s-${l.kind}`}>{statusLabel(l.kind)}</span>
                  <Markdown className="superv-body">{l.body}</Markdown>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {selectedSnapshot?.content.experiments && (
        <div className="card add-form">
          <h3 className="settings-group superv-panel-head">
            <span>Experiments ({selectedSnapshot.content.experiments.length})</span>
            <span className="superv-source superv-source--snapshot">Snapshot</span>
          </h3>
          {selectedSnapshot.content.experiments.length === 0 ? (
            <p className="muted">No experiments yet.</p>
          ) : (
            <ul className="superv-list">
              {selectedSnapshot.content.experiments.map((e) => (
                <li key={e.id} className="superv-item">
                  <div className="superv-item-head">
                    <span className="superv-item-title">{e.name}</span>
                    <span className={`superv-status s-${e.status}`}>{statusLabel(e.status)}</span>
                  </div>
                  {e.resultNote && <Markdown className="superv-body">{e.resultNote}</Markdown>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {selectedSnapshot?.content.report && (
        <div className="card add-form">
          <h3 className="settings-group superv-panel-head">
            <span>Report progress ({selectedSnapshot.content.report.length})</span>
            <span className="superv-source superv-source--snapshot">Snapshot</span>
          </h3>
          {selectedSnapshot.content.report.length === 0 ? (
            <p className="muted">No report sections yet.</p>
          ) : (
            <ul className="superv-list">
              {selectedSnapshot.content.report.map((r) => (
                <li key={r.id} className="superv-item">
                  <div className="superv-item-head">
                    <span className="superv-item-title"><MarkdownInline>{r.title}</MarkdownInline></span>
                    <span className={`superv-status s-${r.status}`}>{statusLabel(r.status)}</span>
                  </div>
                  <span className="muted superv-meta">{r.wordCount} words</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
