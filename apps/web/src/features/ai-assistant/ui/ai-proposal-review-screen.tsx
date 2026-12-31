"use client";

import { formatError } from "@/lib/format-error";
import { logToApp } from "@/lib/error-report/app-log";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { AiEvidence, AiWriteProposal } from "@weaveforge/core";
import { getContainer } from "@/bootstrap";
import { AI_PROPOSALS_CHANGED_EVENT, announceAiProposalsChanged } from "@/lib/parts";
import { Markdown } from "@/components/markdown/markdown";
import { ScreenHead } from "@/components/screen-head";
import { FormError } from "@/components/form-error";
import { EmptyState } from "@/components/empty-state";
import { NavIcon } from "@/app/nav-icon";
import { ScreenLoader } from "@/components/weaveforge-loader";
import { loadCiteLinkCatalog, useWikilinkNavigation } from "@/lib/hooks/use-cite-links";
import { readyCore } from "@/lib/rust-core";
import { groupProposals, KIND_GROUP_PREFIX, runBulk, type ProposalGrouping } from "../application/parts";
import { useUndoWindow } from "./use-undo-window";
import { Button } from "@/components/button";
import { MoreMenu } from "@/components/header-actions";
import type { MenuItem } from "@/components/menu";

/** A proposal's text, rendered so its `[[links]]` are links, not brackets (E36). */
function ProposalMarkdown({ text }: { text: string }) {
  const { resolveWikilink, onWikilinkClick } = useWikilinkNavigation();
  const options = useMemo(() => ({ resolveWikilink }), [resolveWikilink]);
  return (
    <div className="wikilink-markdown-scope" onClick={onWikilinkClick}>
      <Markdown className="ai-proposal-content" options={options}>{text}</Markdown>
    </div>
  );
}

/** What a source id points at, once resolved to something a person can read. */
interface SourceTarget {
  title: string;
  href: string;
}

/**
 * Source ids resolved to titles.
 *
 * A proposal records what it read as entity ids, which is right for storage and
 * useless on screen: "Sources: d67bb6f5-970d-…" tells a reviewer nothing about
 * whether the evidence is a paper they trust. The cite-link catalog already
 * carries id → title → href for papers, notes, and report sections, which is
 * exactly the set a proposal can cite.
 */
function useSourceTargets(): Map<string, SourceTarget> {
  const [targets, setTargets] = useState<Map<string, SourceTarget>>(() => new Map());

  useEffect(() => {
    let cancelled = false;
    void loadCiteLinkCatalog()
      .then((catalog) => {
        if (cancelled) return;
        const next = new Map<string, SourceTarget>();
        for (const paper of catalog.papers) {
          next.set(paper.id, { title: paper.title, href: `/papers?paper=${encodeURIComponent(paper.id)}` });
        }
        for (const note of catalog.notes) {
          next.set(note.id, { title: note.title, href: `/notes?page=${encodeURIComponent(note.id)}` });
        }
        for (const section of catalog.sections) {
          next.set(section.id, {
            title: section.title,
            href: `/report?section=${encodeURIComponent(section.id)}`,
          });
        }
        setTargets(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return targets;
}

/** A source id shortened for display, for the ones nothing resolves. */
function unresolvedSourceLabel(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 12) return trimmed;
  // A bare id is not worth 36 characters of a sentence; a URL keeps its shape.
  return /^[0-9a-f-]{32,}$/i.test(trimmed) ? `${trimmed.slice(0, 8)}…` : trimmed;
}

const label: Record<AiWriteProposal["kind"], string> = {
  append_paper_note: "Append to paper note", create_vault_note: "Create note",
  create_log_entry: "Create log entry", paper_update: "Paper update",
  paper_field_value: "Extraction field value",
  reading_list_change: "Reading-list change", relation: "Graph relation",
  zotero_import: "Zotero import", milestone_follow_up: "Milestone follow-up",
  experiment_follow_up: "Experiment follow-up",
  edit_vault_note: "Edit note", append_vault_note: "Append to note",
  report_edit: "Report section notes", milestone_status: "Milestone status",
  experiment_update: "Experiment update", paper_annotation: "Paper highlight",
};

function reviewHeading(item: AiWriteProposal): string {
  if (item.kind === "append_paper_note") return "Add this to the end of the paper note";
  if (item.kind === "zotero_import" && item.content.startsWith("**Add paper:")) return "Add paper";
  if (item.kind === "paper_field_value") {
    const fieldId =
      typeof item.payload?.fieldId === "string" && item.payload.fieldId.trim()
        ? item.payload.fieldId.trim()
        : "field";
    const claimed =
      typeof item.payload?.fieldName === "string" && item.payload.fieldName.trim()
        ? item.payload.fieldName.trim()
        : null;
    // fieldId is authoritative; claimed name is an unverified MCP hint. So the
    // name leads — it is the only part a reader recognises — and the id
    // follows it, shortened, as the thing that decides where the value lands.
    const shown = unresolvedSourceLabel(fieldId);
    return claimed && claimed !== fieldId
      ? `Set field «${claimed}» (id ${shown}) on this paper`
      : `Set field ${shown} on this paper`;
  }
  return label[item.kind];
}

/** The nav icon of what a suggestion changes. */
function kindIcon(kind: AiWriteProposal["kind"]): string {
  switch (kind) {
    case "create_vault_note": case "edit_vault_note": case "append_vault_note":
      return "notes";
    case "create_log_entry":
      return "calendar";
    case "experiment_update": case "experiment_follow_up":
      return "flask";
    case "milestone_status": case "milestone_follow_up":
      return "flag";
    case "report_edit":
      return "doc";
    case "reading_list_change":
      return "list";
    case "relation":
      return "graph";
    default:
      return "book";
  }
}

/** Kinds that make something new, so their Before is empty. */
const CREATES: ReadonlySet<AiWriteProposal["kind"]> = new Set(["create_vault_note", "create_log_entry"]);

function approveLabel(item: AiWriteProposal): string {
  if (item.kind === "append_paper_note") return "Accept and append";
  if (item.kind === "paper_field_value") return "Accept and write cell";
  return "Accept";
}

/** One piece of claim-level provenance: excerpt with the used sentence lit up. */
function EvidencePane({ evidence }: { evidence: AiEvidence }) {
  const highlight = useMemo(
    () => readyCore().highlightWithinExcerpt(evidence.excerpt, evidence.locus),
    [evidence.excerpt, evidence.locus],
  );
  const link = useMemo(() => {
    // Jump-to-passage only when we have a locus.
    if (evidence.paperId && evidence.locus) {
      return readyCore().buildLocusLink({
        paperId: evidence.paperId,
        locus: evidence.locus,
        page: evidence.page,
      });
    }
    if (evidence.paperId) {
      // Always bind the open link to evidence.paperId (ignore spoofed app hrefs).
      return `/papers?paper=${encodeURIComponent(evidence.paperId)}`;
    }
    return readyCore().sanitizeReaderHref(evidence.href) ?? readyCore().sanitizeAppHref(evidence.href);
  }, [evidence.href, evidence.paperId, evidence.locus, evidence.page]);

  const locusMiss =
    Boolean(evidence.locus) && highlight == null;

  return (
    <div className="ai-evidence">
      <div className="ai-evidence-head">
        <span className="ai-evidence-source">{evidence.label ?? "Source"}</span>
        {highlight?.confidence === "low" && (
          <span className="ai-evidence-warn" title="The source may have changed since this was cited">
            Unverified match
          </span>
        )}
        {locusMiss && (
          <span className="ai-evidence-warn" title="The cited sentence could not be located in this excerpt">
            Locus not found
          </span>
        )}
      </div>
      <blockquote className="ai-evidence-excerpt">
        {highlight ? (
          <>
            <span className="ai-evidence-dim">{highlight.before}</span>
            <mark className="ai-evidence-mark">{highlight.match}</mark>
            <span className="ai-evidence-dim">{highlight.after}</span>
          </>
        ) : (
          <span>{evidence.excerpt}</span>
        )}
      </blockquote>
      {link && (
        <Link className="ai-evidence-open" href={link}>
          {evidence.locus ? "Open source at this passage →" : "Open source →"}
        </Link>
      )}
    </div>
  );
}

export function AiProposalReviewScreen() {
  const router = useRouter();
  const [items, setItems] = useState<AiWriteProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; title: string } | null>(null);
  const sourceTargets = useSourceTargets();
  const reloadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Keeps the current list on screen while reloading; no loading flash.
  const reload = useCallback(async () => {
    const mine = ++reloadSeqRef.current;
    try {
      const next = await getContainer().aiProposals.listPending();
      if (!mountedRef.current || mine !== reloadSeqRef.current) return;
      setItems(next);
      setError(null);
    } catch (err) {
      if (!mountedRef.current || mine !== reloadSeqRef.current) return;
      setError(formatError(err));
    } finally {
      if (mountedRef.current && mine === reloadSeqRef.current) setLoading(false);
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  // Suggestions the folder inbox imports while this screen is open. Only the list is refreshed:
  // this screen announces its own changes too, and must not clear the error it shows after them.
  useEffect(() => {
    const onChange = () => {
      const mine = ++reloadSeqRef.current;
      void getContainer()
        .aiProposals.listPending()
        .then((next) => {
          if (mountedRef.current && mine === reloadSeqRef.current) setItems(next);
        })
        .catch((err) => {
          logToApp({ level: "warn", source: "ai-review", message: "Could not refresh pending AI proposals", detail: formatError(err) });
        });
    };
    window.addEventListener(AI_PROPOSALS_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(AI_PROPOSALS_CHANGED_EVENT, onChange);
  }, []);
  const changed = () => announceAiProposalsChanged(getContainer().aiProposals);
  async function run(id: string, action: "approve" | "reject") {
    setBusy(id); setError(null); setCreated(null);
    const item = items.find((entry) => entry.id === id);
    try {
      let conflicted = false;
      let refreshFailed = false;
      if (action === "reject") await getContainer().aiProposals.reject(id);
      else {
        conflicted = (await getContainer().aiProposals.approve(id)) === "conflicted";
        // E27: a new note gets a link, not just a vanished card.
        // The approve already landed, so a failed page lookup must not read as a failed approve.
        if (!conflicted && item) {
          try {
            const pages = await getContainer().vault.listPages();
            const index = readyCore().createdPageIndex(item, pages) as number | null;
            const page = index === null ? null : pages[index];
            if (page) setCreated({ id: page.id, title: page.title });
          } catch { refreshFailed = true; }
        }
      }
      changed(); await reload();
      if (conflicted) setError("Not applied: the target changed since this was suggested.");
      else if (refreshFailed) setError("Accepted, but the page list could not refresh.");
    } catch (err) { setError(formatError(err)); }
    finally { setBusy(null); }
  }
  const [grouping, setGrouping] = useState<ProposalGrouping | "newest">("newest");
  const [filterText, setFilterText] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const undoWindow = useUndoWindow();
  const scheduled = undoWindow.scheduled;
  // Proposals waiting out the undo window leave the list, so the bulk action
  // reads as done; undo brings them back.
  const visible = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return items.filter((item) => {
      if (scheduled?.ids.has(item.id)) return false;
      if (!q) return true;
      return `${label[item.kind]} ${reviewHeading(item)} ${item.content}`.toLowerCase().includes(q);
    });
  }, [items, scheduled, filterText]);

  function dismissWithUndo(id: string) {
    setError(null);
    setCreated(null);
    undoWindow.schedule("Dismissing suggestion…", [id], () => void run(id, "reject"));
  }

  const keyHandlersRef = useRef({ run, dismissWithUndo });
  keyHandlersRef.current = { run, dismissWithUndo };

  // Keyboard triage: j/k move between suggestions, a accepts, d dismisses (AI-2).
  useEffect(() => {
    if (visible.length === 0) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j") { e.preventDefault(); setActiveIdx((i) => Math.min(visible.length - 1, i + 1)); }
      else if (e.key === "k") { e.preventDefault(); setActiveIdx((i) => Math.max(0, i - 1)); }
      else if (e.key === "a" && busy === null) {
        const cur = visible[Math.min(activeIdx, visible.length - 1)];
        if (cur) { e.preventDefault(); void keyHandlersRef.current.run(cur.id, "approve"); }
      } else if (e.key === "d" && busy === null) {
        const cur = visible[Math.min(activeIdx, visible.length - 1)];
        if (cur) { e.preventDefault(); keyHandlersRef.current.dismissWithUndo(cur.id); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible, activeIdx, busy]);
  // Bulk approve only touches what the user sees, so it follows the filtered list.
  const appendOnly = visible.filter((item) => item.kind === "append_paper_note");
  function approveAll() {
    if (!appendOnly.length) return;
    const ids = appendOnly.map((item) => item.id);
    const count = `${ids.length} suggestion${ids.length === 1 ? "" : "s"}`;
    setError(null); setCreated(null);
    undoWindow.schedule(`Accepting ${count}…`, ids, () => void (async () => {
      setBusy("all");
      try {
        const conflicted = await getContainer().aiProposals.approveSafeBatch(ids);
        changed(); await reload();
        if (conflicted) setError(`${conflicted} not applied: the target changed since it was suggested.`);
      } catch (err) { setError(formatError(err)); }
      finally { setBusy(null); }
    })());
  }
  const groups = useMemo(
    () =>
      (grouping === "newest"
        ? [{ key: "", items: [...visible].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }]
        : groupProposals(visible, grouping, [...sourceTargets.keys()])
      ).filter((g) => g.items.length > 0),
    [visible, grouping, sourceTargets],
  );
  function groupLabel(key: string): string {
    if (grouping === "kind") return label[key as AiWriteProposal["kind"]] ?? key;
    if (key.startsWith(KIND_GROUP_PREFIX)) {
      const kind = key.slice(KIND_GROUP_PREFIX.length) as AiWriteProposal["kind"];
      return label[kind] ?? kind;
    }
    return sourceTargets.get(key)?.title ?? unresolvedSourceLabel(key);
  }
  function bulk(ids: readonly string[], action: "approve" | "reject") {
    if (!ids.length) return;
    const count = `${ids.length} suggestion${ids.length === 1 ? "" : "s"}`;
    setError(null); setCreated(null);
    undoWindow.schedule(`${action === "approve" ? "Accepting" : "Dismissing"} ${count}…`, ids, () => void (async () => {
      setBusy("all");
      try {
        const facade = getContainer().aiProposals;
        const result = await runBulk(ids, (id) => (action === "approve" ? facade.approve(id) : facade.reject(id)));
        changed(); await reload();
        const problems: string[] = [];
        if (result.conflicted.length) problems.push(`${result.conflicted.length} not applied: the target changed since it was suggested.`);
        if (result.failed) {
          problems.push(`Stopped: ${formatError(result.failed.error)} ${result.untouched.length + 1} still pending.`);
        }
        setError(problems.length ? problems.join(" ") : null);
      } catch (err) { setError(formatError(err)); }
      finally { setBusy(null); }
    })());
  }
  if (loading) return <ScreenLoader />;
  const bulkOff = busy !== null || visible.length < 2;
  const more: MenuItem[] = [
    { id: "accept-all", label: "Accept all", disabled: bulkOff, onSelect: () => bulk(visible.map((item) => item.id), "approve") },
    { id: "dismiss-all", label: "Dismiss all", danger: true, disabled: bulkOff, onSelect: () => bulk(visible.map((item) => item.id), "reject") },
    ...(appendOnly.length > 1
      ? [{ id: "append-only", label: `Accept the ${appendOnly.length} that only add`, disabled: busy !== null, onSelect: () => approveAll() }]
      : []),
    { id: "order-sep", label: "", kind: "separator" },
    { id: "newest", label: "Newest first", kind: "check", checked: grouping === "newest", onSelect: () => setGrouping("newest") },
    { id: "by-document", label: "Group by document", kind: "check", checked: grouping === "document", onSelect: () => setGrouping("document") },
    { id: "by-kind", label: "Group by kind", kind: "check", checked: grouping === "kind", onSelect: () => setGrouping("kind") },
    { id: "settings-sep", label: "", kind: "separator" },
    { id: "settings", label: "AI settings", onSelect: () => router.push("/settings") },
  ];
  return <section className="screen ai-review-screen">
    <ScreenHead
      title="AI suggestions"
      eyebrow={visible.length > 0 ? `${visible.length} waiting` : undefined}
    >
      {appendOnly.length > 1 && (
        <Button size="sm" disabled={busy !== null} onClick={() => approveAll()}>
          Accept safe ({appendOnly.length})
        </Button>
      )}
      <MoreMenu items={more} />
    </ScreenHead>
    {items.length > 0 && (
      <div className="filter-row" role="group" aria-label="Organise suggestions">
        <input
          type="search"
          className="search-input"
          placeholder="Filter suggestions…"
          aria-label="Filter suggestions"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
        />
        <div className="wf-seg" role="group" aria-label="Group suggestions">
          <Button variant={grouping === "newest" ? "primary" : "ghost"} size="sm" onClick={() => setGrouping("newest")}>Newest</Button>
          <Button variant={grouping === "document" ? "primary" : "ghost"} size="sm" onClick={() => setGrouping("document")}>By document</Button>
          <Button variant={grouping === "kind" ? "primary" : "ghost"} size="sm" onClick={() => setGrouping("kind")}>By kind</Button>
        </div>
        <span className="muted" style={{ fontSize: "var(--fs-xs)", marginLeft: "auto" }}>Keys: j/k · a accept · d dismiss</span>
      </div>
    )}
    {error && <FormError>{error}</FormError>}
    {created && <p className="muted" role="status">Created &ldquo;{created.title}&rdquo;. <Link href={`/notes?page=${encodeURIComponent(created.id)}`}>Open page &rarr;</Link></p>}
    {undoWindow.scheduled && <div className="card ai-review-undo" role="status"><span>{undoWindow.scheduled.label}</span><Button variant="secondary" size="sm" onClick={undoWindow.undo}>Undo</Button></div>}
    {!items.length ? <EmptyState variant="first-run" icon={<NavIcon name="sparkle" />} title="Nothing to review" body="New AI suggestions will appear here. Nothing changes in your research workspace until you accept it." /> : groups.map((group) => <section key={group.key} className="ai-review-group" aria-label={group.key ? groupLabel(group.key) : "Suggestions"}>
      {group.key && <div className="ai-review-group-head">
        <h3>{groupLabel(group.key)} <span className="muted">({group.items.length})</span></h3>
        {group.items.length > 1 && <div className="ai-review-bulk">
          <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => bulk(group.items.map((item) => item.id), "reject")}>Dismiss {group.items.length}</Button>
          <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => bulk(group.items.map((item) => item.id), "approve")}>Accept {group.items.length}</Button>
        </div>}
      </div>}
      <ul className="card ai-review-rows">{group.items.map((item) => {
        const evidence = item.evidence ?? [];
        const preview = readyCore().splitProposalContent(item.content);
        const title = preview.title ?? reviewHeading(item);
        return <li key={item.id} className="ai-review-row">
          <div className="ai-review-what">
            <span className="ai-review-icon" aria-hidden="true"><NavIcon name={kindIcon(item.kind)} /></span>
            <div>
              <span className="ai-review-kind">{label[item.kind]}</span>
              <strong className="ai-review-title">{title}</strong>
            </div>
          </div>
          <div className="ai-review-change">
            {CREATES.has(item.kind) && <span className="state-chip" data-state="done" style={{ justifySelf: "start" }}>New</span>}
            {preview.body && <div className="ai-review-box is-after" data-state="done"><span className="ai-review-boxlabel">{CREATES.has(item.kind) ? "Content" : "After"}</span><ProposalMarkdown text={preview.body} /></div>}
            {evidence.length > 0 && <div className="ai-review-evidence">
              <h4 className="ai-review-colhead">Evidence</h4>
              {evidence.map((ev, i) => <EvidencePane key={`${item.id}-${ev.sourceId}-${i}`} evidence={ev} />)}
            </div>}
            {evidence.length === 0 && item.sourceLinks.length > 0 && (
              <p className="ai-review-sources muted">
                <span className="ai-review-sources-label">Sources</span>
                {item.sourceLinks.map((raw, i) => {
                  const target = sourceTargets.get(raw.trim());
                  const href = target?.href ?? readyCore().sanitizeReaderHref(raw) ?? readyCore().sanitizeAppHref(raw);
                  const text = target?.title ?? unresolvedSourceLabel(raw);
                  const key = `${item.id}-src-${i}`;
                  return href ? (
                    <Link className="ai-review-source" key={key} href={href} title={raw}>
                      {text}
                    </Link>
                  ) : (
                    <span className="ai-review-source" key={key} title={raw}>
                      {text}
                    </span>
                  );
                })}
              </p>
            )}
          </div>
          <div className="ai-review-actions"><Button variant="ghost" disabled={busy !== null} onClick={() => dismissWithUndo(item.id)}>Dismiss</Button><Button variant="primary" disabled={busy !== null} onClick={() => void run(item.id, "approve")}>{busy === item.id ? "Applying…" : approveLabel(item)}</Button></div>
        </li>;
      })}</ul>
    </section>)}
  </section>;
}
