"use client";

import type { Paper } from "@weaveforge/core";

import Link from "next/link";
import type { ReactNode } from "react";
import { CommentsToggle } from "@/features/sharing/ui/comments-toggle";
import { SharedPaperImages } from "@/features/sharing/ui/shared-paper-images";
import { AddToLibraryButton } from "@/features/sharing/ui/add-to-library-button";
import { DuplicateCopyButton } from "@/features/sharing/ui/duplicate-copy-button";
import { sharedAccessLabel, sharedItemHref, sharedItemTypeLabel } from "@/features/sharing/ui/shared-item-routes";
import { relayNoteHref } from "@/features/sharing/domain/relay-share";
import { OpenIcon } from "@/components/view-icons";
import { IconLink } from "@/components/button";
import { Chip } from "@/components/controls";
import { Markdown, MarkdownInline } from "@/components/markdown/markdown";
import type { SharedItemDetail } from "@/features/sharing/application/parts";
import { readyCore, typedCore } from "@/lib/rust-core";
import { statusKey } from "@/lib/head-count";
import { NavIcon } from "@/app/nav-icon";

/** Why an org share made before project files reads on its card only. */
const STALE_NOTE = "Shared before project files: ask them to share it again to open it.";

/** Resource kinds that only live as cards (no dedicated detail page for comments). */
const CARD_COMMENTS = new Set(["milestone", "reading_list"]);

export function SharedItemRenderer({
  item,
  ownerName,
  canComment = false,
  filesMode = false,
}: {
  item: SharedItemDetail;
  ownerName: string;
  canComment?: boolean;
  /** Files mode: the item screens read my own files, so an org (database) share has nothing to open. */
  filesMode?: boolean;
}) {
  // A relay note opens in the read-only viewer; its id is a share key, so no comments.
  const stale = filesMode && !item.relayKey;
  const href = item.relayKey ? relayNoteHref(item.relayKey) : stale ? null : sharedItemHref(item);
  const commentsOnCard = CARD_COMMENTS.has(item.kind) && !item.relayKey;
  const staleNote = stale && <p className="muted">{STALE_NOTE}</p>;

  if (item.kind === "paper" && item.paper) {
    return (
      <SharedPaperCard
        paper={item.paper}
        href={href}
        ownerName={ownerName}
        ownerId={item.ownerId}
        canComment={canComment}
        staleNote={staleNote}
      />
    );
  }

  if (item.kind === "vault_page" && item.vaultPage) {
    const page = item.vaultPage;
    const snippet = readyCore().cardSnippet(page.body, 120);
    return (
      <SharedCard
        item={item}
        href={href}
        title={page.title}
        ownerName={ownerName}
        canComment={canComment}
        footEnd={href !== null && <DuplicateCopyButton resourceType={item.kind} resourceId={item.id} ownerId={item.ownerId} />}
      >
        {snippet && <p className="muted">{snippet}{page.body.length > 120 ? "…" : ""}</p>}
        {staleNote}
      </SharedCard>
    );
  }

  if (item.kind === "experiment" && item.experiment) {
    const exp = item.experiment;
    const metrics = Object.entries(exp.metrics ?? {});
    return (
      // A relay experiment is a snapshot read on this card: there is no page of it to open.
      <SharedCard item={item} href={item.relayKey ? null : href} title={exp.name} ownerName={ownerName} canComment={canComment}>
        {exp.hypothesis && <Markdown className="muted">{exp.hypothesis}</Markdown>}
        {staleNote}
        {metrics.length > 0 && (
          <div className="metric-chips">
            {metrics.slice(0, 4).map(([k, v]) => (
              <span key={k} className="metric-chip">
                {/* Through the shared formatter, not `String(v)`. That call had
                    both halves of the bug the experiment page was reported
                    for: an object rendered as the literal `[object Object]`,
                    and a number lost the precision every other surface shows
                    it with — `0.22` here against `0.2200` there, for the same
                    run. */}
                <em>{k}</em> {typedCore().formatMetricCell(k, v)}
              </span>
            ))}
          </div>
        )}
      </SharedCard>
    );
  }

  return (
    <SharedCard
      item={item}
      href={href}
      title={item.title}
      ownerName={ownerName}
      canComment={canComment}
      footStart={
        commentsOnCard && (
          <CommentsToggle resourceType={item.kind} resourceId={item.id} canComment={canComment} />
        )
      }
    >
      {item.kind === "paper" && <SharedPaperImages metadata={item.metadata} />}
      {staleNote}
    </SharedCard>
  );
}

/**
 * The card every non-paper share uses: type icon and title, who shared it, the
 * kind's own body, and a foot of state chips, then add-to-library and open around any extras.
 */
function SharedCard({
  item,
  href,
  title,
  ownerName,
  canComment,
  footStart,
  footEnd,
  children,
}: {
  item: SharedItemDetail;
  /** null: the card is all there is (a relay snapshot), so nothing opens and nothing is copied. */
  href: string | null;
  title: string;
  ownerName: string;
  canComment: boolean;
  footStart?: ReactNode;
  footEnd?: ReactNode;
  children?: ReactNode;
}) {
  const body = (
    <>
      <SharedHead kind={item.kind} ownerName={ownerName}>
        <h3 className="card-title"><MarkdownInline>{title}</MarkdownInline></h3>
      </SharedHead>
      {children}
    </>
  );
  const status = item.status ? readyCore().enumLabel(STATUS_KIND[item.kind] ?? "", item.status) : null;
  return (
    <li className="card exp-item shared-item">
      {href === null ? (
        <div className="shared-item-link">{body}</div>
      ) : (
        <Link href={href} className="shared-item-link">
          {body}
        </Link>
      )}
      <div className="card-foot shared-item-foot">
        <ShareChips status={status} statusKey={statusKey(item.status)} access={sharedAccessLabel(canComment, item.relayAccess)} />
        {footStart}
        {/* A relay share's id is a share key, not a file, so a pin of it would never list. */}
        {href !== null && !item.relayKey && (
          <AddToLibraryButton resourceType={item.kind} resourceId={item.id} ownerId={item.ownerId} />
        )}
        {footEnd}
        {href !== null && (
          <IconLink href={href} label="Open">
            <OpenIcon />
          </IconLink>
        )}
      </div>
    </li>
  );
}

function SharedPaperCard({
  paper,
  href,
  ownerName,
  ownerId,
  canComment,
  staleNote,
}: {
  paper: Paper;
  /** null: an old org share in files mode, read on the card only. */
  href: string | null;
  ownerName: string;
  ownerId: string;
  canComment: boolean;
  staleNote?: ReactNode;
}) {
  const snippet = readyCore().cardSnippet(paper.summary ?? "", 150);

  const body = (
    <>
      <SharedHead kind="paper" ownerName={ownerName}>
        <h3 className="paper-card-title"><MarkdownInline>{paper.title}</MarkdownInline></h3>
      </SharedHead>
      {paper.authors.length > 0 && (
        <p className="muted paper-card-authors">
          {paper.authors.slice(0, 4).join(", ")}
          {paper.authors.length > 4 ? " et al." : ""}
          {paper.year ? ` · ${paper.year}` : ""}
        </p>
      )}
      {snippet && <p className="paper-card-snippet">{snippet}</p>}
      {paper.tags.length > 0 && (
        <div className="tag-chips">
          {paper.tags.map((t) => (
            <Chip key={t}>
              #{t}
            </Chip>
          ))}
        </div>
      )}
      <SharedPaperImages metadata={paper.metadata} />
      <SharedPaperAnnotations metadata={paper.metadata} />
      {staleNote}
    </>
  );
  return (
    <li className="card paper-card shared-item">
      {href === null ? (
        <div className="shared-item-link paper-card">{body}</div>
      ) : (
        <Link href={href} className="shared-item-link paper-card">
          {body}
        </Link>
      )}
      <div className="card-foot paper-card-foot shared-item-foot">
        <ShareChips status={readyCore().enumLabel("paperStatus", paper.status)} statusKey={statusKey(paper.status)} access={sharedAccessLabel(canComment)} />
        {href !== null && (
          <>
            <AddToLibraryButton resourceType="paper" resourceId={paper.id} ownerId={ownerId} />
            <DuplicateCopyButton resourceType="paper" resourceId={paper.id} ownerId={ownerId} />
            <IconLink href={href} label="Open note">
              <OpenIcon />
            </IconLink>
          </>
        )}
      </div>
    </li>
  );
}

/** The label set each kind's status is spelled with; others are humanised. */
const STATUS_KIND: Partial<Record<SharedItemDetail["kind"], string>> = {
  paper: "paperStatus",
  milestone: "milestoneStatus",
  experiment: "experimentStatus",
};

/** Each kind's icon, the same glyph its sidebar entry uses. */
const KIND_ICON: Record<SharedItemDetail["kind"], string> = {
  paper: "book",
  vault_page: "notes",
  reading_list: "list",
  experiment: "flask",
  milestone: "flag",
  report_section: "doc",
};

/** The card's head: what kind it is as an icon, the title, then who shared it. */
function SharedHead({ kind, ownerName, children }: { kind: SharedItemDetail["kind"]; ownerName: string; children: ReactNode }) {
  const label = sharedItemTypeLabel(kind);
  return (
    <>
      <div className="card-head shared-card-head">
        <span className="shared-type-icon" aria-hidden="true"><NavIcon name={KIND_ICON[kind]} /></span>
        {children}
      </div>
      <p className="muted shared-line">{ownerName} shared {/^[aeiou]/.test(label) ? "an" : "a"} {label}</p>
    </>
  );
}

/**
 * The item's status and what the share lets me do with it, as state chips at the foot's start.
 * The status chip takes its own status's colour token, so Done, In progress and Planned differ.
 */
function ShareChips({ status, statusKey, access }: { status: string | null; statusKey?: string; access: string }) {
  return (
    <span className="shared-chips">
      {status && (
        <span className="state-chip" data-state="active" data-status={statusKey}>
          {status}
        </span>
      )}
      <span className="state-chip" data-state="idle">{access}</span>
    </span>
  );
}

/** Read-only paper card for the native Papers list when item is pinned from a share. */
export function PinnedPaperBadge({ ownerName }: { ownerName?: string }) {
  if (!ownerName) return null;
  return <SharedBy ownerName={ownerName} />;
}

/** Who shared an item: a plain chip in a slot the shared screen can hide. */
function SharedBy({ ownerName }: { ownerName: string }) {
  return (
    <span className="shared-by-chip">
      <Chip>Shared by {ownerName}</Chip>
    </span>
  );
}

export function SharedPaperAnnotations({ metadata }: { metadata?: Record<string, unknown> }) {
  const summary = readyCore().sharedPaperAnnotationSummary(metadata);
  if (summary.count === 0) return null;
  return (
    <div className="shared-paper-annotations" aria-label="Shared annotations">
      <span className="metric-chip">
        <em>annotations</em> {summary.count}
      </span>
      {/* Samples have no id; two can share an opening, so the index disambiguates. */}
      {summary.samples.map((s, i) => (
        <p key={`${i}:${s}`} className="muted paper-card-snippet">
          “{s.slice(0, 120)}
          {s.length > 120 ? "…" : ""}”
        </p>
      ))}
    </div>
  );
}
