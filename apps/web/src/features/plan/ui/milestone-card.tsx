"use client";

import { useState, type SyntheticEvent } from "react";
import {
  type Experiment,
  type Milestone,
  type MilestoneStatus,
  type Paper,
} from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { deletedMessage, removeLater, useHiddenKeys } from "@/lib/toast/index";
import { EntityCard } from "@/components/entity-card";
import { EntityCardMenu } from "@/components/entity-card-menu";
import { CommentsToggle, PinnedPaperBadge } from "@/features/sharing";
import { localIsoDay } from "@/features/plan/application/parts";
import { formatError } from "@/lib/format-error";
import { localOffset } from "@/lib/parts-1";
import { logToApp } from "@/lib/error-report/app-log";
import { runReported } from "@/lib/parts";
import { StatusSelect } from "@/components/status-select";
import { Button } from "@/components/button";
import { MilestoneForm } from "./milestone-form";
import { planChipTarget } from "./plan-chip";
import { Chip } from "@/components/controls";
import { readyCore } from "@/lib/rust-core";
import { Markdown, MarkdownInline } from "@/components/markdown/markdown";
import { depsProgress, longDate, nextChip, shortDate } from "./plan-next";

/** Chip clicks stay on the chip: the card under them opens on click. */
const stop = (e: SyntheticEvent) => e.stopPropagation();

export function MilestoneCard({
  milestone: m,
  labels,
  papers,
  experiments,
  milestones,
  next = false,
  readOnly = false,
  isPinned = false,
  sharedByName,
  canComment = false,
  onReplace,
  onChanged,
  onError,
  onJump,
}: {
  milestone: Milestone;
  labels: Map<string, string>;
  papers: Paper[];
  experiments: Experiment[];
  milestones: Milestone[];
  /** The milestone the plan is heading for: drawn open, with its progress. */
  next?: boolean;
  readOnly?: boolean;
  isPinned?: boolean;
  sharedByName?: string;
  canComment?: boolean;
  onReplace: (m: Milestone) => void;
  onChanged: () => void;
  onError: (message: string) => void;
  onJump?: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const hidden = useHiddenKeys().has(milestoneKey(m.id));

  async function setStatus(status: MilestoneStatus) {
    await runReported(async () => {
      const updated = await getContainer().plan.manageMilestone.setStatus(m.id, status);
      onReplace(updated);
      try {
        await getContainer().plan.notifyMilestone("status", updated);
      } catch (err) {
        logToApp({ level: "warn", source: "plan", message: "Milestone notification failed", detail: formatError(err) });
      }
    }, onError);
  }

  // Rule D-07: the card goes at once; the delete runs when the Undo toast closes.
  function remove() {
    removeLater({
      key: milestoneKey(m.id),
      message: deletedMessage(m.title),
      remove: () => getContainer().plan.manageMilestone.remove(m.id),
      onDeleted: onChanged,
    });
  }

  function unpin() {
    removeLater({
      key: milestoneKey(m.id),
      message: `"${m.title}" removed from your plan`,
      remove: () => getContainer().sharing.unpinShared("milestone", m.id),
      onDeleted: onChanged,
    });
  }

  if (hidden) return null;

  if (editing && !readOnly) {
    return (
      <div className="card exp-item">
        <MilestoneForm
          initial={m}
          papers={papers}
          experiments={experiments}
          milestones={milestones}
          onCancel={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false);
            await onChanged();
          }}
        />
      </div>
    );
  }

  const due = m.targetDate ? readyCore().daysUntilDate(m.targetDate, localIsoDay()) : null;
  const progress = next ? depsProgress(m, milestones, experiments, papers) : null;

  // A row: date, title, status. The next milestone opens up instead: a chip
  // with how far off it is, its full date, a large title and what is cleared.
  return (
    <EntityCard
      id={`milestone-${m.id}`}
      className={next ? "milestone-item milestone-next" : "milestone-item milestone-row"}
      tone={next ? "next" : m.status}
      title={m.title}
      leading={
        next ? (
          <>
            <span className="milestone-next-chip">{nextChip(due)}</span>
            {m.targetDate && <span className="milestone-next-date">{longDate(m.targetDate)}</span>}
          </>
        ) : (
          <span className="milestone-date">{m.targetDate ? shortDate(m.targetDate) : "No date"}</span>
        )
      }
      badge={readOnly ? <PinnedPaperBadge ownerName={sharedByName} /> : undefined}
      status={
        next ? undefined : (
          <>
            {due != null && due < 0 && m.status !== "done" && (
              <strong className="milestone-overdue">{-due}d overdue</strong>
            )}
            <StatusSelect
              value={m.status}
              statuses={readyCore().MILESTONE_STATUSES}
              onChange={(st) => void setStatus(st)}
              disabled={readOnly}
              label={`Status of ${m.title}`}
            />
          </>
        )
      }
      menu={
        <EntityCardMenu
          resourceType="milestone"
          resourceId={m.id}
          title={`Share: ${m.title}`}
          name={m.title}
          onDelete={isPinned ? unpin : readOnly ? undefined : remove}
          deleteLabel={isPinned ? "Remove from plan" : "Delete milestone"}
          extraItems={readOnly ? [] : [{ id: "edit", label: "Edit", onSelect: () => setEditing(true) }]}
        />
      }
      actions={
        <CommentsToggle
          resourceType="milestone"
          resourceId={m.id}
          canComment={readOnly ? canComment : true}
          isOwner={!readOnly}
        />
      }
    >
      {progress && (
        <div className="milestone-progress">
          <div
            className="progress-bar"
            role="progressbar"
            aria-label={`Dependencies cleared for ${m.title}`}
            aria-valuenow={progress.done}
            aria-valuemin={0}
            aria-valuemax={progress.total}
          >
            <span style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
          <span>{progress.done} of {progress.total} dependencies cleared</span>
        </div>
      )}
      {next && !readOnly && (
        <div className="milestone-next-actions">
          <Button variant="primary" onClick={() => void setStatus("done")}>Mark done</Button>
          <Button onClick={() => setEditing(true)}>Edit</Button>
        </div>
      )}
      {m.description && <Markdown className="summary">{m.description}</Markdown>}
      {m.dependencies.length > 0 && (
        <div className="plan-chips" onClick={stop} onKeyDown={stop}>
          <span className="plan-chips-label">Waits for:</span>
          {m.dependencies.map((d, i) => {
            const labelText = d.kind === "external" ? d.label : labels.get(d.refId ?? "") ?? d.label ?? d.refId;
            const target = planChipTarget(d, labels, milestones);
            const body = <><em>{d.kind}</em> {labelText}</>;
            if (target.kind === "jump" && onJump) {
              return (
                <Chip key={i} onClick={() => onJump(target.milestoneId)} title={`Jump to ${labelText}`}>
                  {body}
                </Chip>
              );
            }
            if (target.kind === "link") {
              return target.external ? (
                <Chip key={i} href={target.href} target="_blank" rel="noreferrer" title={target.href}>
                  {body}
                </Chip>
              ) : (
                <Chip key={i} href={target.href} title={`Open ${labelText}`}>
                  {body}
                </Chip>
              );
            }
            return (
              <Chip key={i} title={target.kind === "missing" ? `${labelText} was deleted` : undefined}>
                {target.kind === "missing" ? <s>{body}</s> : body}
              </Chip>
            );
          })}
        </div>
      )}
      {m.compute.length > 0 && (
        <div className="metric-chips">
          <span className="plan-chips-label">Compute:</span>
          {m.compute.map((c, i) => (
            <span key={i} className="metric-chip">
              <em>{c.resource}</em>
              {[c.count != null ? `×${c.count}` : null, c.hours != null ? `~${c.hours}h` : null]
                .filter(Boolean)
                .join(" ")}
              {c.notes ? <> — <MarkdownInline>{c.notes}</MarkdownInline></> : null}
            </span>
          ))}
        </div>
      )}
    </EntityCard>
  );
}

/** The key a milestone card hides under while its Undo toast shows. */
export const milestoneKey = (id: string) => `milestone:${id}`;
